# TrueCar API Discovery

## Target

Public TrueCar used-car marketplace: https://www.truecar.com/used-cars-for-sale/listings/

## Selected API (primary)

- Endpoint: `POST https://www.truecar.com/graphql`
- Operation: `SearchListings`
- Auth: no login or API key. First-party consumer session cookies from a normal TrueCar page request.
- HTTP client: `impit`, browser profile `chrome`, shared `CookieJar` for warm-up and GraphQL.

## Request contract

Warm-up once per session:

- `GET` the resolved listings URL, for example
  `https://www.truecar.com/used-cars-for-sale/listings/chevrolet/malibu/`
- Keep the `CookieJar` populated by the response. The important cookies include
  `_abp_auth_p` and `_abp_auth_s`.
- Use the same client, cookie jar, and proxy session for the GraphQL call.

GraphQL call:

- `POST https://www.truecar.com/graphql`
- Headers:
  - `Content-Type: application/json`
  - `Origin: https://www.truecar.com`
  - `Referer: <warm-up URL>`
  - `x-gql-operation-name: SearchListings`
  - `authorization-mode: consumer`
- Body: `{ operationName: "SearchListings", query, variables }`
- Variables:
  ```json
  {
    "filters": { "condition": "USED", "fallbackStrategy": "SIMPLE", "truecarPlus": false },
    "first": 30,
    "offset": 0,
    "sort": "BEST_MATCH"
  }
  ```
- The field arguments must be `filters`, `first`, `offset`, and `sort`. `dealType` is
  optional and is not required.

## Response shape

`data.marketplaceListingSearch`:

- `totalCount`
- `pageInfo.hasNextPage`
- `edges[]`:
  - `cursor`
  - `node.id`, `node.isMultiLocation`, `node.tcplusEligible`, `node.distanceRetailing`,
    `node.saved`, `node.partnerPreferred`
  - `node.pricing`: `listPrice`, `baseMsrp`, `totalMsrp`, `exclusion`, `discountLabel`, `subTotal`
  - `node.marketAnalysis.priceQuality`
  - `node.dealership`: `id`, `databaseId`, `name`, `parentDealershipName`,
    `location.geolocation.city`, `location.geolocation.state`
  - `node.vehicle`: `vin`, `year`, `make`, `model`, `style`, `mileage`, `condition`,
    `bodyStyle`, `certifiedPreOwned`, `fuelType`, `transmission`, `engine`, `exteriorColor`,
    `interiorColor`, `keyFeatures`, `mpg`
  - `node.conditionHistory`: `accidentCount`, `ownerCount`, `isCleanTitle`
  - `node.galleryImages.edges[].node`: `url`, `width`, `height`

## Pagination

- Use the integer `offset` variable. Start at `0` and advance by the number of edges
  returned (`30` for a full page).
- Stop when `pageInfo.hasNextPage` is false, when no edges are returned, or when the
  requested result count is reached.
- Do **not** use `after` or `pageInfo.endCursor`. TrueCar accepts `after` but ignores it,
  so every request returns the first page.

Evidence (2026-11-29, direct connection, chrome profile):

| Request | Edges | First VIN | Overlap with offset 0 |
|---|---:|---|---:|
| `offset: 0` | 30 | `1G1ZD5ST7SF125120` | 30/30 |
| `offset: 30` | 30 | `1G1ZD5ST9SF132165` | 0/30 |
| `offset: 60` | 30 | `1G1ZD5ST8PF245743` | 0/30 |
| `after: "MzA"` | 30 | `1G1ZD5ST7SF125120` | 30/30 |

## Client profile matrix

| # | Profile | Headers | Result (2026-11-29) |
|---|---|---|---|
| 1 | `chrome` | impit defaults + `Origin`, `Referer`, `x-gql-operation-name`, `authorization-mode` | HTTP 200 JSON, 30 edges |
| 2 | `chrome` | impit defaults only | not tested |
| 3 | `firefox` | not tested | not tested |

The winning row is #1. A US residential IP was used for the evidence above; the actor
still defaults to Apify residential proxy for production runs.

## Field mapping to dataset

- `listing_id` -> `node.id`
- `vin` -> `node.vehicle.vin`
- `url` -> `https://www.truecar.com/used-cars-for-sale/listing/<vin>/`
- `image_url` / `image_urls` / `image_count` -> `node.galleryImages.edges[].node.url`
- `year`, `make`, `make_slug`, `make_id` -> `node.vehicle.year`, `node.vehicle.make`
- `model`, `model_slug`, `model_id` -> `node.vehicle.model`
- `trim`, `style`, `style_id`, `drive_type`, `electric_range` -> `node.vehicle.style`
- `price`, `base_msrp`, `total_msrp`, `price_exclusion`, `price_discount_label`, `subtotal`
  -> `node.pricing`
- `price_quality` -> `node.marketAnalysis.priceQuality`
- `mileage`, `condition`, `body_style`, `certified_pre_owned`, `fuel_type`, `transmission`,
  `engine`, `exterior_color`, `interior_color`, `key_features` -> `node.vehicle`
- `mpg_city`, `mpg_highway`, `mpg_combined` -> `node.vehicle.mpg`
- `accident_count`, `owner_count`, `is_clean_title` -> `node.conditionHistory`
- `dealership_id`, `dealership_database_id`, `dealership_name`, `parent_dealership_name`
  -> `node.dealership`
- `location_city`, `location_state`, `location` -> `node.dealership.location.geolocation`
- `is_multi_location`, `tcplus_eligible`, `distance_retailing`, `is_saved`,
  `partner_preferred` -> `node`
- `cursor` -> `edge.cursor`

## Rejected candidates

- `after` cursor pagination: accepted by the schema but ignored; returns page one.
- `page` or `offset` inside `filters`: HTTP 400.
- `after: "MzA"` / `after: "30"`: same result as no cursor.
- Legacy `/abp/api/vehicles/used/listings`: HTTP 404.
- HTML parsing / embedded page state: not the primary path; it duplicates the API data.
- Browser automation: not needed while the GraphQL endpoint accepts the warm-up session.

## Failure log

| Date | Symptom | Cause | Fix | Check that catches it |
|---|---|---|---|---|
| 2026-11-29 | Dataset repeated the same 30 listings; duplicate counter climbed | Actor sent GraphQL `after`; TrueCar ignores it and always returns offset 0 | Use integer `offset`, advanced by `edges.length` | Offset 0/30/60 returned zero overlap; a 60-item run saved 60 unique VINs |
| 2026-11-29 | Make-only or location-only runs could inherit the default URL's make and model | New `startUrl` default contributed a make/model to every run | Explicit make, model, location, or year now ignores the URL's make/model | Default-input run stayed Chevrolet Malibu; make/model precedence check |

## Cloud verification

Deployed as `just_martin/truecar-scraper`, build `1.0.1`
(actor `eEYcM6AqmS7e1I9c0`) on 2026-11-29. Residential proxy enabled.

| Input | Items | Unique VINs | Unique IDs | Result |
|---|---:|---:|---:|---|
| `make=toyota, model=camry, results_wanted=60` | 60 | 60 | 60 | All Toyota Camry, no repeats |
| `model=malibu, results_wanted=30` | 30 | 30 | 30 | All Chevrolet Malibu |
| `location=Dallas, TX, results_wanted=20` | 20 | 20 | 20 | All locations TX, mixed makes |
| default input, `results_wanted=20` | 20 | 20 | 20 | Mixed makes, generic URL |
| `make=toyota, results_wanted=20` | 20 | 20 | 20 | All Toyota, mixed models |

Runs: `ypxJknppOBujyi5jZ`, `EwReHPUq7dT7PLLiv`, `YOyuCv5m1wgrvGe8z`,
`V3GP9Zb8NWJaYYPpm`, `tvtZUOK6imkBdsi91`. All `SUCCEEDED`.
