import { Dataset } from 'crawlee';
import { Actor, log } from 'apify';
import { gotScraping } from 'got-scraping';
import { readFile } from 'node:fs/promises';
import { CookieJar } from 'tough-cookie';

const PAGE_SIZE = 30;
const PUSH_BATCH_SIZE = 20;
const GRAPHQL_ENDPOINT = 'https://www.truecar.com/graphql';
const BASE_LISTINGS_URL = 'https://www.truecar.com/used-cars-for-sale/listings/';

const DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
};

const WARM_UP_HEADERS = {
    ...DEFAULT_HEADERS,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Upgrade-Insecure-Requests': '1',
};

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
        featuredImage: galleryImages(galleryImagesCount: 1) {
          edges {
            node {
              url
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

const parseStartUrl = (startUrl) => {
    if (!startUrl) return {};

    try {
        const url = new URL(startUrl);
        const segments = url.pathname.split('/').filter(Boolean);
        const listingsIdx = segments.indexOf('listings');
        const makeSlug = listingsIdx >= 0 ? segments[listingsIdx + 1] : undefined;
        const modelCandidate = listingsIdx >= 0 ? segments[listingsIdx + 2] : undefined;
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

const extractCookieHeader = (setCookieHeaders) => {
    if (!setCookieHeaders) return '';

    const headers = Array.isArray(setCookieHeaders)
        ? setCookieHeaders
        : [setCookieHeaders];

    const cookieMap = new Map();
    for (const header of headers) {
        const pair = String(header).split(';')[0]?.trim();
        if (!pair || !pair.includes('=')) continue;
        const [name, ...valueParts] = pair.split('=');
        cookieMap.set(name.trim(), `${name.trim()}=${valueParts.join('=').trim()}`);
    }

    return Array.from(cookieMap.values()).join('; ');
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

const mergeCookiePairs = (...cookieStrings) => {
    const cookieMap = new Map();

    for (const cookieString of cookieStrings) {
        if (!cookieString) continue;
        for (const rawPart of String(cookieString).split(';')) {
            const part = rawPart.trim();
            if (!part || !part.includes('=')) continue;
            const [name, ...valueParts] = part.split('=');
            const key = name.trim();
            if (!key) continue;
            cookieMap.set(key, `${key}=${valueParts.join('=').trim()}`);
        }
    }

    return Array.from(cookieMap.values()).join('; ');
};

const isAuthRelatedError = (message) => /Missing JWT|UNAUTHENTICATED|Unexpected token '<'|Access Denied|Captcha/i.test(String(message || ''));
const isRetryableNetworkError = (message) => /Timeout|ECONNRESET|EAI_AGAIN|socket hang up/i.test(String(message || ''));
const isHtmlChallengeError = (message) => /Unexpected token ["']<|Access Denied|Captcha/i.test(String(message || ''));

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

const loadSchemaProperties = async () => {
    try {
        const rawSchema = await readFile('.actor/input_schema.json', 'utf8');
        const parsedSchema = JSON.parse(rawSchema);
        return parsedSchema?.properties || {};
    } catch {
        return {};
    }
};

const getSchemaFieldFallback = (schemaProperties, key) => {
    const field = schemaProperties[key];
    if (!field) return undefined;
    if (field.default !== undefined) return field.default;
    if (field.prefill !== undefined) return field.prefill;
    return undefined;
};

const fetchWarmUpCookies = async ({ warmUpUrl, proxyUrl }) => {
    const cookieJar = new CookieJar();
    const warmUpCandidates = Array.from(new Set([
        warmUpUrl,
        BASE_LISTINGS_URL,
        'https://www.truecar.com/',
    ].filter(Boolean)));

    let lastErrorMessage = '';

    for (let attempt = 1; attempt <= 3; attempt++) {
        for (const candidateUrl of warmUpCandidates) {
            try {
                const response = await gotScraping.get(candidateUrl, {
                    proxyUrl,
                    cookieJar,
                    headers: WARM_UP_HEADERS,
                    timeout: { request: 45000 },
                });

                const headerCookies = extractCookieHeader(response.headers['set-cookie']);
                const jarCookies = await cookieJar.getCookieString('https://www.truecar.com/');
                const mergedCookies = mergeCookiePairs(headerCookies, jarCookies);

                if (mergedCookies) {
                    return { cookieHeader: mergedCookies, cookieJar };
                }
            } catch (error) {
                lastErrorMessage = error?.message || 'Unknown warm-up error';
            }
        }

        log.warning(`Warm-up attempt ${attempt}/3 did not produce cookies${lastErrorMessage ? `: ${lastErrorMessage}` : ''}`);
    }

    return { cookieHeader: '', cookieJar };
};

const fetchSearchPage = async ({ filters, after, proxyUrl, cookieHeader, cookieJar, referer }) => {
    const payload = {
        operationName: 'SearchListings',
        query: SEARCH_LISTINGS_QUERY,
        variables: {
            filters,
            first: PAGE_SIZE,
            after,
            sort: 'BEST_MATCH',
        },
    };

    const response = await gotScraping.post(GRAPHQL_ENDPOINT, {
        proxyUrl,
        cookieJar,
        headers: {
            ...DEFAULT_HEADERS,
            'Content-Type': 'application/json',
            'Origin': 'https://www.truecar.com',
            'Referer': referer,
            'x-gql-operation-name': 'SearchListings',
                'authorization-mode': 'consumer',
                ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        },
        json: payload,
        timeout: { request: 45000 },
    });

    let result;
    try {
        result = typeof response.body === 'string'
            ? JSON.parse(response.body)
            : response.body;
    } catch {
        throw new Error('Unexpected token "<" while parsing API response body.');
    }

    if (result?.errors?.length) {
        throw new Error(result.errors.map((error) => error.message).join('; '));
    }

    return result?.data?.marketplaceListingSearch;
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
    const featuredImage = node.featuredImage?.edges?.[0]?.node?.url || null;

    return cleanRecord({
        listing_id: node.id || null,
        vin,
        image_url: featuredImage,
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

const schemaProperties = await loadSchemaProperties();
const input = (await Actor.getInput()) || {};
const getResolvedInput = (key) => input[key] ?? getSchemaFieldFallback(schemaProperties, key);

const startUrl = getResolvedInput('startUrl');
const make = getResolvedInput('make');
const model = getResolvedInput('model');
const year_min = getResolvedInput('year_min');
const year_max = getResolvedInput('year_max');
const results_wanted = getResolvedInput('results_wanted');
const proxyConfig = input.proxyConfiguration;

const parsedFromUrl = parseStartUrl(startUrl);
const makeSlug = toSlug(parsedFromUrl.makeSlug || make);
const modelSlug = toSlug(parsedFromUrl.modelSlug || model);

if (!makeSlug) {
    throw new Error('Missing make. Provide either `make` input or a valid `startUrl`.');
}

const yearRange = normalizeYearRange(
    year_min ?? parsedFromUrl.yearMin,
    year_max ?? parsedFromUrl.yearMax,
);

const resultsWanted = toPositiveInt(results_wanted);
const pageLimit = Math.max(3, Math.min(200, Math.ceil(resultsWanted / PAGE_SIZE) * 3));

if (!resultsWanted) {
    throw new Error('Missing or invalid input: results_wanted. Provide a positive integer in input.');
}

const proxyConfiguration = proxyConfig
    ? await Actor.createProxyConfiguration(proxyConfig)
    : undefined;
const proxyUrl = proxyConfiguration
    ? await proxyConfiguration.newUrl()
    : undefined;

const filters = {
    condition: 'USED',
    fallbackStrategy: 'SIMPLE',
    truecarPlus: false,
    makeModelTrim: modelSlug
        ? [{ makeSlug, modelSlug }]
        : [{ makeSlug }],
};

if (yearRange) {
    filters.year = yearRange;
}

const warmUpUrl = startUrl || buildListingsUrl({
    makeSlug,
    modelSlug,
    withinRadius: parsedFromUrl.withinRadius,
    yearRange,
});

let { cookieHeader, cookieJar } = await fetchWarmUpCookies({ warmUpUrl, proxyUrl });
if (!cookieHeader) {
    log.warning('Proceeding without warm-up cookies. Will retry warm-up automatically on auth errors.');
}

log.info(`Starting extraction for make="${makeSlug}"${modelSlug ? ` model="${modelSlug}"` : ''} with target=${resultsWanted}`);

let savedCount = 0;
let page = 1;
let afterCursor = null;
const seenIds = new Set();
let activeProxyUrl = proxyUrl;
let recoveredRetryCount = 0;

const refreshSession = async () => {
    const candidates = [];

    if (proxyConfiguration) {
        const rotatingProxyUrl = await proxyConfiguration.newUrl(`session_${Date.now()}_${Math.floor(Math.random() * 100000)}`);
        candidates.push(rotatingProxyUrl);
    }

    if (proxyConfiguration) {
        candidates.push(undefined);
    }

    if (!proxyConfiguration) {
        candidates.push(undefined);
    }

    for (const candidateProxyUrl of candidates) {
        const refreshed = await fetchWarmUpCookies({ warmUpUrl, proxyUrl: candidateProxyUrl });
        if (refreshed.cookieHeader) {
            if (proxyConfiguration && candidateProxyUrl === undefined) {
                log.warning('Proxy warm-up failed; temporarily falling back to direct connection.');
            }
            return {
                cookieHeader: refreshed.cookieHeader,
                cookieJar: refreshed.cookieJar,
                proxyUrl: candidateProxyUrl,
            };
        }
    }

    return {
        cookieHeader: '',
        cookieJar: new CookieJar(),
        proxyUrl: candidates[0],
    };
};

while (savedCount < resultsWanted && page <= pageLimit) {
    let searchPage;
    let retriesUsed = 0;
    for (let attempt = 1; attempt <= 6; attempt++) {
        try {
            searchPage = await fetchSearchPage({
                filters,
                after: afterCursor,
                proxyUrl: activeProxyUrl,
                cookieHeader,
                cookieJar,
                referer: warmUpUrl,
            });
            break;
        } catch (error) {
            const errorMessage = error?.message || 'Unknown API error';
            const shouldRefreshSession = isAuthRelatedError(errorMessage) || isRetryableNetworkError(errorMessage);
            if (shouldRefreshSession) {
                const refreshed = await refreshSession();
                cookieHeader = refreshed.cookieHeader || cookieHeader;
                cookieJar = refreshed.cookieJar || cookieJar;
                activeProxyUrl = refreshed.proxyUrl;
            }

            if (attempt === 6) {
                log.error(`Failed to fetch API page ${page}: ${errorMessage}`);
                searchPage = null;
                break;
            }

            retriesUsed = attempt;
            if (isHtmlChallengeError(errorMessage) && attempt < 3) {
                log.debug(`Transient challenge response on page ${page}, retrying (attempt ${attempt}/6).`);
            } else {
                log.warning(`GraphQL request failed (attempt ${attempt}/6): ${errorMessage}`);
            }
        }
    }

    if (!searchPage) {
        log.warning('Stopping pagination due to repeated API failures.');
        break;
    }

    if (retriesUsed > 0) {
        recoveredRetryCount += retriesUsed;
        log.info(`Recovered page ${page} after ${retriesUsed} retr${retriesUsed === 1 ? 'y' : 'ies'}.`);
    }

    const edges = searchPage?.edges || [];
    if (!edges.length) {
        log.info('No more API results returned.');
        break;
    }

    const mapped = edges
        .map((edge) => mapEdgeToRecord(edge))
        .filter((item) => {
            const uniqueId = item.vin || item.listing_id;
            if (!uniqueId || seenIds.has(uniqueId)) return false;
            seenIds.add(uniqueId);
            return true;
        });

    const remaining = resultsWanted - savedCount;
    const toSave = mapped.slice(0, remaining);

    if (toSave.length) {
        const chunks = chunkItems(toSave, PUSH_BATCH_SIZE);
        for (const chunk of chunks) {
            await Dataset.pushData(chunk);
            savedCount += chunk.length;
            log.info(`Saved batch: ${chunk.length} items (${savedCount}/${resultsWanted})`);
        }
    }

    const nextCursor = searchPage?.pageInfo?.endCursor;
    if (!searchPage?.pageInfo?.hasNextPage || !nextCursor) {
        log.info('No more pages available from source.');
        break;
    }

    afterCursor = nextCursor;
    page += 1;
}

if (recoveredRetryCount > 0) {
    log.info(`Run completed with ${recoveredRetryCount} recovered retr${recoveredRetryCount === 1 ? 'y' : 'ies'}.`);
}
log.info(`Scraper completed. Total saved: ${savedCount}`);
await Actor.exit();
