
import { Actor, log } from 'apify';
import { Impit } from 'impit';
import { CookieJar } from 'tough-cookie';

const PAGE_SIZE = 30;
const PUSH_BATCH_SIZE = 20;
const GALLERY_IMAGE_LIMIT = 50;
const GRAPHQL_ENDPOINT = 'https://www.truecar.com/graphql';
const BASE_LISTINGS_URL = 'https://www.truecar.com/used-cars-for-sale/listings/';
const GRAPHQL_OPERATION_NAME = 'SearchListings';
const PROXY_URL_TIMEOUT_MS = 10000;
const WARM_UP_REQUEST_TIMEOUT_MS = 15000;
const GRAPHQL_REQUEST_TIMEOUT_MS = 30000;

const createHttpClient = ({ proxyUrl, cookieJar }) => new Impit({
    browser: 'chrome',
    ignoreTlsErrors: true,
    followRedirects: true,
    maxRedirects: 10,
    cookieJar,
    ...(proxyUrl ? { proxyUrl } : {}),
});

const SEARCH_LISTINGS_QUERY = `
query SearchListings($filters: MarketplaceListingFilters!, $first: Int, $after: String, $sort: ListingsSort) {
  marketplaceListingSearch(filters: $filters, first: $first, after: $after, sort: $sort) {
    totalCount
    pageInfo {
      hasNextPage
      endCursor
    }
    edges {
      cursor
      node {
        id
        isMultiLocation
        tcplusEligible
        distanceRetailing
        saved
        partnerPreferred
        pricing {
          listPrice
          baseMsrp
          totalMsrp
          exclusion
          discountLabel
          subTotal
        }
        marketAnalysis {
          priceQuality
        }
        dealership {
          id
          databaseId
          name
          parentDealershipName
          location {
            geolocation {
              city
              state
            }
          }
        }
        vehicle {
          condition
          exteriorColor
          interiorColor
          engine
          bodyStyle
          certifiedPreOwned
          fuelType
          transmission
          vin
          keyFeatures
          mpg {
            combined
            city
            highway
          }
          make {
            databaseId
            name
            slug
          }
          model {
            databaseId
            name
            slug
          }
          year
          mileage
          style {
            name
            databaseId
            trimName
            driveType
            electricRange
          }
        }
        conditionHistory {
          accidentCount
          ownerCount
          isCleanTitle
        }
        galleryImages(galleryImagesCount: ${GALLERY_IMAGE_LIMIT}) {
          edges {
            node {
              url
              width
              height
            }
          }
        }
      }
    }
  }
}
`;

const toSlug = (value) => String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const toPositiveInt = (value) => {
    const parsed = Number.parseInt(String(value), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const withTimeout = async (promise, ms, message) => {
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(message)), ms);
    });

    try {
        return await Promise.race([promise, timeoutPromise]);
    } finally {
        clearTimeout(timeoutId);
    }
};

const createProxySessionId = () => `truecar_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;

const parseStartUrl = (startUrl) => {
    if (!startUrl) return {};

    try {
        const url = new URL(startUrl);
        const segments = url.pathname.split('/').filter(Boolean);
        const listingsIdx = segments.indexOf('listings');
        const makeCandidate = listingsIdx >= 0 ? segments[listingsIdx + 1] : undefined;
        const makeSlug = makeCandidate && !makeCandidate.startsWith('location-')
            ? makeCandidate
            : undefined;
        const modelCandidate = makeSlug ? segments[listingsIdx + 2] : undefined;
        const modelSlug = modelCandidate && !modelCandidate.startsWith('location-')
            ? modelCandidate
            : undefined;

        const locationSegment = segments.find((segment) => segment.startsWith('location-'));
        let withinRadius;
        if (locationSegment) {
            const locationMatch = locationSegment.match(/^location-([a-z-]+)-([a-z]{2})$/i);
            if (locationMatch) {
                withinRadius = {
                    city: toSlug(locationMatch[1]),
                    state: toSlug(locationMatch[2]),
                };
            }
        }

        return {
            makeSlug,
            modelSlug,
            withinRadius,
            yearMin: url.searchParams.get('yearMin'),
            yearMax: url.searchParams.get('yearMax'),
        };
    } catch {
        return {};
    }
};

const parseLocation = (value) => {
    const normalized = String(value || '').trim();
    if (!normalized) return undefined;

    const match = normalized.match(/^(.+?)[,\s]+([a-z]{2})$/i);
    if (!match) return undefined;

    const city = toSlug(match[1]);
    const state = toSlug(match[2]);
    return city && state ? { city, state } : undefined;
};

const normalizeYearRange = (yearMin, yearMax) => {
    const min = toPositiveInt(yearMin);
    const max = toPositiveInt(yearMax);

    if (!min && !max) return undefined;
    if (min && max) {
        return min <= max
            ? { min, max }
            : { min: max, max: min };
    }

    const singleYear = min || max;
    return { min: singleYear, max: singleYear };
};

const buildListingsUrl = ({ makeSlug, modelSlug, withinRadius, yearRange }) => {
    let pathname = BASE_LISTINGS_URL;
    if (makeSlug) pathname += `${makeSlug}/`;
    if (modelSlug) pathname += `${modelSlug}/`;
    if (withinRadius?.city && withinRadius?.state) {
        pathname += `location-${withinRadius.city}-${withinRadius.state}/`;
    }

    const url = new URL(pathname);
    if (yearRange?.min) url.searchParams.set('yearMin', String(yearRange.min));
    if (yearRange?.max) url.searchParams.set('yearMax', String(yearRange.max));

    return url.href;
};

const isChallengePage = (html) => {
    const text = String(html || '').toLowerCase();

    return [
        'access denied',
        'verify you are human',
        'captcha',
        'cloudflare',
        'request unsuccessful',
        'blocked',
        'perimeterx',
        'px-captcha',
    ].some((marker) => text.includes(marker));
};

const isHtmlResponse = (body, contentType) => /text\/html/i.test(String(contentType || '')) || /^\s*</.test(String(body || ''));
const isAuthRelatedError = (message) => /Missing JWT|UNAUTHENTICATED|authorization|auth/i.test(String(message || ''));
const isRetryableNetworkError = (message) => /Timeout|timed out|ECONNRESET|EAI_AGAIN|socket hang up|ETIMEDOUT/i.test(String(message || ''));
const isRetryableResponseError = (message) => /GraphQL HTTP (403|429|5\d{2})/i.test(String(message || ''));
const hasAuthCookies = (cookieHeader) => /(?:^|;\s*)_abp_auth_[ps]=/i.test(String(cookieHeader || ''));

const chunkItems = (items, size) => {
    const chunks = [];
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size));
    }
    return chunks;
};

const cleanValue = (value) => {
    if (value === null || value === undefined || value === '') return undefined;

    if (Array.isArray(value)) {
        const cleanedArray = value
            .map((item) => cleanValue(item))
            .filter((item) => item !== undefined);
        return cleanedArray.length ? cleanedArray : undefined;
    }

    if (typeof value === 'object') {
        const cleanedObject = {};
        for (const [key, nestedValue] of Object.entries(value)) {
            const cleanedNestedValue = cleanValue(nestedValue);
            if (cleanedNestedValue !== undefined) {
                cleanedObject[key] = cleanedNestedValue;
            }
        }
        return Object.keys(cleanedObject).length ? cleanedObject : undefined;
    }

    return value;
};

const cleanRecord = (record) => cleanValue(record) || {};


const buildSearchPayload = ({ filters, after }) => ({
    operationName: GRAPHQL_OPERATION_NAME,
    query: SEARCH_LISTINGS_QUERY,
    variables: {
        filters,
        first: PAGE_SIZE,
        after,
        sort: 'BEST_MATCH',
    },
});

const extractMakeSlugs = (html) => {
    const slugs = [...String(html || '').matchAll(/used-cars-for-sale\/listings\/([a-z0-9-]+)\//gi)]
        .map((match) => match[1]);

    return [...new Set(slugs)].filter((slug) => (
        !/^(body|fuel|location|price)-/i.test(slug)
        && slug !== 'inventory'
    ));
};

const fetchWarmUpCookies = async ({ warmUpUrl, proxyUrl }) => {
    const cookieJar = new CookieJar();
    const client = createHttpClient({ proxyUrl, cookieJar });
    const warmUpCandidates = Array.from(new Set([
        warmUpUrl,
        BASE_LISTINGS_URL,
        'https://www.truecar.com/',
    ].filter(Boolean)));

    let lastErrorMessage = '';

    for (let attempt = 1; attempt <= 2; attempt++) {
        for (const candidateUrl of warmUpCandidates) {
            try {
                log.info(`Warm-up request ${attempt}/2: ${candidateUrl}`);
                const response = await client.fetch(candidateUrl, {
                    timeout: WARM_UP_REQUEST_TIMEOUT_MS,
                    redirect: 'follow',
                });
                const body = await response.text();

                if (response.status >= 400) {
                    lastErrorMessage = `Warm-up HTTP ${response.status}`;
                    continue;
                }

                if (isChallengePage(body)) {
                    lastErrorMessage = 'Warm-up returned a challenge page';
                    continue;
                }

                const cookieHeader = await cookieJar.getCookieString('https://www.truecar.com/');
                const makeSlugs = extractMakeSlugs(body);

                return { cookieHeader, cookieJar, client, makeSlugs };
            } catch (error) {
                lastErrorMessage = error?.message || 'Unknown warm-up error';
            }
        }

        log.warning(`Warm-up attempt ${attempt}/2 did not produce a usable session${lastErrorMessage ? `: ${lastErrorMessage}` : ''}`);
    }

    return {
        cookieHeader: '',
        cookieJar,
        client,
        makeSlugs: [],
    };
};

const fetchSearchPage = async ({ filters, after, client, referer }) => {
    const response = await client.fetch(GRAPHQL_ENDPOINT, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-cache',
            'Pragma': 'no-cache',
            'Origin': 'https://www.truecar.com',
            'Referer': referer,
            'x-gql-operation-name': GRAPHQL_OPERATION_NAME,
            'authorization-mode': 'consumer',
        },
        body: JSON.stringify(buildSearchPayload({ filters, after })),
        timeout: GRAPHQL_REQUEST_TIMEOUT_MS,
        redirect: 'follow',
    });
    const responseBody = await response.text();

    if (response.status >= 400) {
        throw new Error(`GraphQL HTTP ${response.status}. Truecar usually blocks direct traffic; enable Apify Proxy with a working residential group.`);
    }

    if (isHtmlResponse(responseBody, response.headers.get('content-type'))) {
        if (isChallengePage(responseBody)) {
            throw new Error(`Challenge HTML response from GraphQL (HTTP ${response.status || 200})`);
        }
        throw new Error('Received HTML instead of JSON from GraphQL');
    }

    let result;
    try {
        result = JSON.parse(responseBody);
    } catch {
        throw new Error(`Invalid JSON from GraphQL: ${String(responseBody || '').slice(0, 120)}`);
    }

    if (result?.errors?.length) {
        throw new Error(result.errors.map((error) => error.message).join('; '));
    }

    const searchPage = result?.data?.marketplaceListingSearch;
    if (!searchPage) {
        throw new Error(`GraphQL response missing marketplaceListingSearch. Keys: ${Object.keys(result?.data || {}).join(', ')}`);
    }

    return searchPage;
};

const mapEdgeToRecord = (edge) => {
    const node = edge?.node || {};
    const vehicle = node.vehicle || {};
    const style = vehicle.style || {};
    const pricing = node.pricing || {};
    const marketAnalysis = node.marketAnalysis || {};
    const conditionHistory = node.conditionHistory || {};
    const dealership = node.dealership || {};
    const geolocation = dealership.location?.geolocation || {};
    const vin = vehicle.vin || null;
    const galleryImages = (node.galleryImages?.edges || [])
        .map((imageEdge) => imageEdge?.node)
        .filter((imageNode) => imageNode?.url);
    const imageUrls = galleryImages.map((imageNode) => imageNode.url);
    const featuredImage = imageUrls[0] || null;

    return cleanRecord({
        listing_id: node.id || null,
        vin,
        image_url: featuredImage,
        image_urls: imageUrls,
        image_count: imageUrls.length,
        year: vehicle.year ?? null,
        make: vehicle.make?.name ?? null,
        make_slug: vehicle.make?.slug ?? null,
        make_id: vehicle.make?.databaseId ?? null,
        model: vehicle.model?.name ?? null,
        model_slug: vehicle.model?.slug ?? null,
        model_id: vehicle.model?.databaseId ?? null,
        trim: style.trimName ?? null,
        style: style.name ?? null,
        style_id: style.databaseId ?? null,
        drive_type: style.driveType ?? null,
        electric_range: style.electricRange ?? null,
        price: pricing.listPrice ?? null,
        base_msrp: pricing.baseMsrp ?? null,
        total_msrp: pricing.totalMsrp ?? null,
        price_exclusion: pricing.exclusion ?? null,
        price_discount_label: pricing.discountLabel ?? null,
        subtotal: pricing.subTotal ?? null,
        price_quality: marketAnalysis.priceQuality ?? null,
        mileage: vehicle.mileage ?? null,
        condition: vehicle.condition ?? null,
        body_style: vehicle.bodyStyle ?? null,
        certified_pre_owned: vehicle.certifiedPreOwned ?? null,
        fuel_type: vehicle.fuelType ?? null,
        transmission: vehicle.transmission ?? null,
        engine: vehicle.engine ?? null,
        exterior_color: vehicle.exteriorColor ?? null,
        interior_color: vehicle.interiorColor ?? null,
        key_features: vehicle.keyFeatures ?? [],
        mpg_city: vehicle.mpg?.city ?? null,
        mpg_highway: vehicle.mpg?.highway ?? null,
        mpg_combined: vehicle.mpg?.combined ?? null,
        accident_count: conditionHistory.accidentCount ?? null,
        owner_count: conditionHistory.ownerCount ?? null,
        is_clean_title: conditionHistory.isCleanTitle ?? null,
        dealership_id: dealership.id ?? null,
        dealership_database_id: dealership.databaseId ?? null,
        dealership_name: dealership.name ?? null,
        parent_dealership_name: dealership.parentDealershipName ?? null,
        location_city: geolocation.city ?? null,
        location_state: geolocation.state ?? null,
        location: geolocation.city && geolocation.state
            ? `${geolocation.city}, ${geolocation.state}`
            : null,
        is_multi_location: node.isMultiLocation ?? null,
        tcplus_eligible: node.tcplusEligible ?? null,
        distance_retailing: node.distanceRetailing ?? null,
        is_saved: node.saved ?? null,
        partner_preferred: node.partnerPreferred ?? null,
        cursor: edge?.cursor ?? null,
        url: vin ? `https://www.truecar.com/used-cars-for-sale/listing/${vin}/` : null,
    });
};

await Actor.init();

const {
    startUrl,
    location,
    make,
    model,
    year_min: yearMinInput,
    year_max: yearMaxInput,
    results_wanted: resultsWantedInput = 20,
    proxyConfiguration: proxyConfig,
} = (await Actor.getInput()) || {};

const parsedFromUrl = parseStartUrl(startUrl);
const inputMakeSlug = toSlug(make);
const locationFromMake = inputMakeSlug.match(/^location-([a-z-]+)-([a-z]{2})$/i);
const inputLocation = parseLocation(location);
const makeSlug = toSlug(parsedFromUrl.makeSlug || (locationFromMake ? '' : make));
const modelSlug = toSlug(parsedFromUrl.modelSlug || model);
const withinRadius = inputLocation || parsedFromUrl.withinRadius || (locationFromMake
    ? { city: toSlug(locationFromMake[1]), state: toSlug(locationFromMake[2]) }
    : undefined);

const yearRange = normalizeYearRange(
    yearMinInput ?? parsedFromUrl.yearMin,
    yearMaxInput ?? parsedFromUrl.yearMax,
);

const resultsWanted = toPositiveInt(resultsWantedInput);
if (!resultsWanted) {
    throw new Error('Missing or invalid input: results_wanted. Provide a positive integer in input.');
}

const hasCustomProxyUrls = Array.isArray(proxyConfig?.proxyUrls) && proxyConfig.proxyUrls.length > 0;
const usesApifyProxy = Boolean(
    proxyConfig?.useApifyProxy
    || proxyConfig?.apifyProxyGroups?.length
    || proxyConfig?.groups?.length,
);
const proxyConfiguration = proxyConfig && (usesApifyProxy || hasCustomProxyUrls)
    ? await withTimeout(
        Actor.createProxyConfiguration({
            ...proxyConfig,
            ...(!hasCustomProxyUrls
                && usesApifyProxy
                && !proxyConfig.countryCode
                && !proxyConfig.apifyProxyCountry
                ? { countryCode: 'US' }
                : {}),
        }),
        PROXY_URL_TIMEOUT_MS,
        `Timed out while creating Apify Proxy configuration after ${PROXY_URL_TIMEOUT_MS / 1000}s`,
    )
    : undefined;
const modelOnlySearch = Boolean(modelSlug && !makeSlug);
const filters = {
    condition: 'USED',
    fallbackStrategy: 'SIMPLE',
    truecarPlus: false,
};

if (makeSlug) {
    filters.makeModelTrim = modelSlug
        ? [{ makeSlug, modelSlug }]
        : [{ makeSlug }];
}
if (yearRange) {
    filters.year = yearRange;
}
if (withinRadius) {
    filters.withinRadius = withinRadius;
}

const applyModelOnlyFilter = (makeSlugs) => {
    if (!modelOnlySearch || !makeSlugs?.length) return;
    filters.makeModelTrim = makeSlugs.map((makeSlugItem) => ({
        makeSlug: makeSlugItem,
        modelSlug,
    }));
};

const warmUpUrl = startUrl || buildListingsUrl({
    makeSlug,
    modelSlug: makeSlug ? modelSlug : undefined,
    withinRadius,
    yearRange,
});

let targetDescription = 'all used vehicles';
if (modelSlug) targetDescription = `model="${modelSlug}"`;
if (makeSlug) targetDescription = `make="${makeSlug}"${modelSlug ? ` model="${modelSlug}"` : ''}`;
log.info(`Starting API extraction for ${targetDescription} with target=${resultsWanted}`);
log.info(proxyConfiguration ? 'Proxy configuration is enabled.' : 'Proxy configuration is disabled. Truecar may block direct requests.');

const createProxyUrl = async () => {
    if (!proxyConfiguration) return undefined;

    const sessionId = createProxySessionId();
    log.info(`Preparing proxy session ${sessionId}.`);
    return withTimeout(
        proxyConfiguration.newUrl(sessionId),
        PROXY_URL_TIMEOUT_MS,
        `Timed out while creating Apify Proxy URL after ${PROXY_URL_TIMEOUT_MS / 1000}s`,
    );
};

const refreshSession = async () => {
    const candidates = [];
    let fallbackSession;

    if (proxyConfiguration) {
        for (let i = 0; i < 3; i++) {
            try {
                candidates.push({
                    proxyUrl: await createProxyUrl(),
                });
            } catch (error) {
                log.warning(`Proxy session creation failed: ${error?.message || 'Unknown proxy error'}`);
            }
        }
    } else {
        candidates.push({
            proxyUrl: undefined,
        });
    }

    for (const candidate of candidates) {
        const refreshed = await fetchWarmUpCookies({
            warmUpUrl,
            proxyUrl: candidate.proxyUrl,
        });

        if (refreshed.cookieHeader && !fallbackSession) {
            fallbackSession = {
                ...refreshed,
                proxyUrl: candidate.proxyUrl,
            };
        }
        if (hasAuthCookies(refreshed.cookieHeader)) {
            return {
                ...refreshed,
                proxyUrl: candidate.proxyUrl,
            };
        }
    }

    if (fallbackSession) return fallbackSession;

    const cookieJar = new CookieJar();
    const proxyUrl = candidates[0]?.proxyUrl;

    return {
        cookieHeader: '',
        cookieJar,
        client: createHttpClient({ proxyUrl, cookieJar }),
        makeSlugs: [],
    };
};

const initialSession = await refreshSession();
const { cookieHeader } = initialSession;
let { client: httpClient } = initialSession;
applyModelOnlyFilter(initialSession.makeSlugs);

if (!hasAuthCookies(cookieHeader)) {
    log.warning('Warm-up did not produce first-party auth cookies. GraphQL will still be attempted and retried with fresh sessions.');
}

let savedCount = 0;
let page = 1;
let afterCursor;
let recoveredRetryCount = 0;
let duplicateCount = 0;
let skippedEmptyCount = 0;
const seenIds = new Set();
const modelOnlyFilterAvailable = modelOnlySearch && Boolean(initialSession.makeSlugs?.length);
const pageLimit = modelOnlySearch && !modelOnlyFilterAvailable
    ? 200
    : Math.max(1, Math.min(200, Math.ceil(resultsWanted / PAGE_SIZE) + 2));

while (savedCount < resultsWanted && page <= pageLimit) {
    let searchPage;

    for (let attempt = 1; attempt <= 5; attempt++) {
        try {
            searchPage = await fetchSearchPage({
                filters,
                after: afterCursor,
                client: httpClient,
                referer: warmUpUrl,
            });
            break;
        } catch (error) {
            const errorMessage = error?.message || 'Unknown API error';
            const canRefresh = isAuthRelatedError(errorMessage)
                || isRetryableNetworkError(errorMessage)
                || isRetryableResponseError(errorMessage)
                || /Challenge HTML/i.test(errorMessage);

            if (!canRefresh || attempt === 5) {
                throw new Error(`GraphQL extraction failed on page ${page}: ${errorMessage}`);
            }

            log.warning(`GraphQL request failed on page ${page} (attempt ${attempt}/5): ${errorMessage}`);
            const refreshed = await refreshSession();
            httpClient = refreshed.client;
            applyModelOnlyFilter(refreshed.makeSlugs);
            recoveredRetryCount += 1;
        }
    }

    const edges = searchPage?.edges || [];
    if (!edges.length) {
        log.info('No more API results returned.');
        break;
    }

    const mapped = [];
    for (const edge of edges) {
        const item = mapEdgeToRecord(edge);
        const uniqueId = item.vin || item.listing_id;

        if (modelOnlySearch && item.model_slug !== modelSlug) {
            continue;
        }
        if (!uniqueId) {
            skippedEmptyCount += 1;
            continue;
        }
        if (seenIds.has(uniqueId)) {
            duplicateCount += 1;
            continue;
        }

        seenIds.add(uniqueId);
        mapped.push(item);
    }

    if (!mapped.length) {
        const nextCursor = searchPage?.pageInfo?.endCursor;
        if (!searchPage?.pageInfo?.hasNextPage || !nextCursor) {
            log.info(modelOnlySearch
                ? 'No more API pages contained the requested model.'
                : 'No more unique API results returned.');
            break;
        }

        afterCursor = nextCursor;
        page += 1;
        continue;
    }

    const remaining = resultsWanted - savedCount;
    const toSave = mapped.slice(0, remaining);

    for (const chunk of chunkItems(toSave, PUSH_BATCH_SIZE)) {
        await Actor.pushData(chunk);
        savedCount += chunk.length;
        log.info(`Saved batch: ${chunk.length} items (${savedCount}/${resultsWanted})`);
    }

    if (savedCount >= resultsWanted) {
        break;
    }

    const nextCursor = searchPage?.pageInfo?.endCursor;
    if (!searchPage?.pageInfo?.hasNextPage || !nextCursor) {
        log.info('No more pages available from API.');
        break;
    }

    afterCursor = nextCursor;
    page += 1;
}

if (recoveredRetryCount > 0) {
    log.info(`Recovered ${recoveredRetryCount} API request${recoveredRetryCount === 1 ? '' : 's'} after session refresh.`);
}
if (duplicateCount > 0) {
    log.info(`Skipped ${duplicateCount} duplicate record${duplicateCount === 1 ? '' : 's'}.`);
}
if (skippedEmptyCount > 0) {
    log.info(`Skipped ${skippedEmptyCount} record${skippedEmptyCount === 1 ? '' : 's'} without a VIN or listing ID.`);
}

log.info(`Scraper completed. Total saved: ${savedCount}`);
await Actor.exit();
