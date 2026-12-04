## Target
TrueCar used-car marketplace listings (www.truecar.com), public consumer search data.

## Selected API (primary)
- Endpoint: `POST https://www.truecar.com/graphql`
- Operation: `SearchListings`, root field `marketplaceListingSearch`
- Auth: no login, API key, or hardcoded token. A first-party page warm-up supplies browser cookies; the actor creates them at runtime.
- HTTP client: one shared `impit` instance with the `chrome` profile and a `CookieJar`, reused across all pages.
- Verified live on 2026-12-04: HTTP 200, `application/json`, `totalCount=10000`, 30 edges, `pageInfo.hasNextPage=true` (saved sample: `storage/discovery_graphql_offset0.json`).

## Request contract (method, URL, params, headers, auth)
- Method: POST, body `application/json`.
- Variables: `filters` (see below), `first: 30`, `offset: <integer>`, `sort: "BEST_MATCH"`.
- Default filters: `{ condition: "USED", fallbackStrategy: "SIMPLE", truecarPlus: false }`.
- Optional filters built only from runtime input: `makeModelTrim` (requires `makeSlug`, plus `modelSlug` when given), `year: { min, max }`, `withinRadius: { city, state }`.
- Required headers: `Content-Type`, `Origin: https://www.truecar.com`, `Referer` (the listings URL used for warm-up), `x-gql-operation-name: SearchListings`, `authorization-mode: consumer`. Impit generates the browser fingerprint headers; do not hand-write `user-agent`/`sec-ch-ua*`.
- Warm-up: one GET to the effective listings URL before the first GraphQL call. It is bounded and supplies cookies plus make slugs for model-only searches. A failed warm-up is logged and the GraphQL attempt still proceeds.
- Retries: at most 3 attempts per page. Only timeouts, network errors, 403, 429, 5xx, challenge HTML, and auth-related GraphQL errors are retried. Delay is bounded exponential with jitter (500ms, 1000ms, capped 4000ms). A retry opens a fresh proxy session and warm-up; permanent 4xx and malformed payloads fail immediately.

## Response shape (field list + one redacted sample)
```json
{
  "data": {
    "marketplaceListingSearch": {
      "totalCount": 10000,
      "pageInfo": { "hasNextPage": true },
      "edges": [
        {
          "cursor": "MzA",
          "node": {
            "id": "Q29uc3VtZXJTdW1tYXJ5TGlzdGluZy0xQzZS...",
            "pricing": { "listPrice": 19092, "baseMsrp": null, "totalMsrp": null, "exclusion": null, "discountLabel": null, "subTotal": null },
            "marketAnalysis": { "priceQuality": "GOOD" },
            "dealership": { "id": "...", "databaseId": 1234, "name": "AutoNation ...", "parentDealershipName": null, "location": { "geolocation": { "city": "Orlando", "state": "FL" } } },
            "vehicle": { "vin": "1C6RR7WM*******77", "year": 2016, "make": { "name": "Ram", "slug": "ram", "databaseId": 43 }, "model": { "name": "1500", "slug": "1500", "databaseId": 512 }, "mileage": 78000, "condition": "USED", "style": { "name": "...", "trimName": "...", "databaseId": 123, "driveType": "4WD", "electricRange": null } },
            "conditionHistory": { "accidentCount": null, "ownerCount": null, "isCleanTitle": true },
            "galleryImages": { "edges": [ { "node": { "url": "https://listings-prod.tcimg.net/...", "width": 1200, "height": 900 } } ] }
          }
        }
      ]
    }
  }
}
```
Full live samples: `storage/discovery_graphql_offset0.json`, `storage/discovery_light_offset30.json`, `storage/discovery_light_offset60.json`, `storage/discovery_light_after_cursor.json`.

## Pagination
- Use the integer `offset`, starting at 0, advanced by `edges.length`.
- Stop when `pageInfo.hasNextPage` is false, when no edges are returned, when the requested `results_wanted` cap is reached, or at the bounded page limit.
- Do NOT use `after`/endCursor. Live proof 2026-12-04: `after: "MzA="` returned the same 30 VINs as offset 0 (30/30 overlap); offset 30 and offset 60 had 0/30 overlap with offset 0.
- `page` or `offset` inside `filters`: HTTP 400 (rejected).

## Field mapping -> dataset fields
- `listing_id` -> `node.id`
- `vin`, `url` -> `node.vehicle.vin` (url is the canonical listing URL built from the VIN)
- `image_url`, `image_urls`, `image_count` -> `node.galleryImages.edges[].node.url`
- `year`, `make`, `make_slug`, `make_id` -> `node.vehicle.year`, `node.vehicle.make.*`
- `model`, `model_slug`, `model_id` -> `node.vehicle.model.*`
- `trim`, `style`, `style_id`, `drive_type`, `electric_range` -> `node.vehicle.style.*`
- `price`, `base_msrp`, `total_msrp`, `price_exclusion`, `price_discount_label`, `subtotal` -> `node.pricing.*`
- `price_quality` -> `node.marketAnalysis.priceQuality`
- `mileage`, `condition`, `body_style`, `certified_pre_owned`, `fuel_type`, `transmission`, `engine`, `exterior_color`, `interior_color`, `key_features` -> `node.vehicle.*`
- `mpg_city`, `mpg_highway`, `mpg_combined` -> `node.vehicle.mpg.*`
- `accident_count`, `owner_count`, `is_clean_title` -> `node.conditionHistory.*`
- `dealership_id`, `dealership_database_id`, `dealership_name`, `parent_dealership_name` -> `node.dealership.*`
- `location_city`, `location_state`, `location` -> `node.dealership.location.geolocation.*`
- `is_multi_location`, `tcplus_eligible`, `distance_retailing`, `is_saved`, `partner_preferred` -> `node.*`
- `cursor` -> `edge.cursor`
Baseline local run 2026-12-04 produced 20 items / 49 unique fields; every mapped field has a source path in the saved response.

## Rejected candidates (and why)
- `after` cursor pagination: accepted by the schema but ignored by the server; returns page one (30/30 overlap).
- `makeModelTrim: [{ modelSlug: "camry" }]`: rejected, `makeSlug` is a required field of the input object.
- Top-level `model` / `modelSlug` filters: rejected, fields are not defined by `MarketplaceListingFilters`.
- `page` or `offset` inside `filters`: HTTP 400.
- Legacy `/abp/api/vehicles/used/listings`: HTTP 404.
- Introspection (`__type`): disabled by the server.
- HTML/DOM parsing of listings: not used as the data source; the HTML is used only for the warm-up session and make-slug discovery.
- Browser automation: not needed; the GraphQL endpoint is reachable over HTTP.

## Profile matrix (one variable at a time, 2026-12-04)
| # | Profile | Headers | Result | Edges |
|---|---|---|---|---:|
| 1 | impit `chrome` + one warm-up + required headers | impit-generated + origin/referer/auth-mode/content-type | **winner**; actor run saved 20 items in 7.9s | 30/page |
| 2 | impit `chrome`, no warm-up | required headers | HTTP 403 challenge HTML | 0 |
| 3 | impit `firefox`, no warm-up | required headers | HTTP 403 challenge HTML | 0 |
| 4 | impit `chrome131`, no warm-up | generated and explicit header sets | HTTP 403 challenge HTML | 0 |
| 5 | native `fetch`, cold | manual UA | 200 / 30 edges early, then 403 after repeated probing (IP rate limit, not a profile result) | 30 then 0 |
Evidence: `storage/discovery_profile_matrix.json`, `storage/discovery_profile_matrix_variants.json`, `storage/baseline_run.log`. Post-change cloud verification on 2026-12-04: run `fwgjwYmD5maHUkDTF`, Succeeded, 20 items in 9s, one 403 recovered.
Rule observed: keep the warm-up and the required headers together with the `chrome` profile; a cold impit request is not a valid fallback.

## Failure log (append-only: date, symptom, cause, fix)
| Date | Symptom | Cause | Fix | Check that catches it |
|---|---|---|---|---|
| 2026-11-29 | Dataset repeated the same 30 listings; duplicate counter climbed | Actor sent GraphQL `after`; TrueCar ignores it and always returns offset 0 | Use integer `offset`, advanced by `edges.length` | offset 0/30/60 returned zero overlap; a 60-item run saved 60 unique VINs |
| 2026-11-29 | Make-only or location-only runs could inherit the default URL's make and model | New `startUrl` default contributed a make/model to every run | Explicit make, model, location, or year now ignores the URL's make/model | Default-input run stayed Chevrolet Malibu; make/model precedence check |
| 2026-12-04 | Successful Apify run still logged `Warm-up HTTP 403` twice | Up to 6 warm-up requests per session (2 attempts x 3 URLs) hit the rate limit | One bounded warm-up request per session | Local smoke log shows exactly one `Warm-up request:` line |
| 2026-12-04 | Repeated probing ended in 403 on both impit and native fetch | Target rate-limits high request volume from one IP | Retries reduced 5 -> 3 with bounded backoff; session rotation only after a delay | Simulated 429/403 recovery stays inside 3 attempts |
| 2026-12-04 | Model-only search without make metadata could scan 200 pages | Missing make slugs left `makeModelTrim` unset and raised the page limit | Bounded page limit for every mode plus an explicit warning | Model-only smoke run stays within the normal page limit |
| 2026-12-04 | Cloud default run hit GraphQL HTTP 403 on its first page attempt | Residential proxy session was blocked once; no warm-up cookies were accepted for that session | Bounded 3-attempt backoff with a fresh proxy session on retry | Run `fwgjwYmD5maHUkDTF` recovered on attempt 2 and saved 20 items |
