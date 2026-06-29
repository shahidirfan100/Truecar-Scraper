## Selected API

- Endpoint: `https://www.truecar.com/graphql`
- Method: `POST`
- Auth: No user login or API key. The endpoint requires first-party consumer session cookies from a normal TrueCar page warm-up request.
- Pagination: GraphQL cursor pagination with `first` and `after`.
- Main operation: `SearchListings`
- HTTP client: Works with `gotScraping` when the warm-up session is accepted.

## Discovery Summary

URLScan public search for `domain:truecar.com` showed recent scans of the root domain were blocked by TrueCar's protection layer, while older successful scans confirmed a structured JavaScript application backed by GraphQL. Direct tests against legacy `/abp/api/vehicles/used/listings` endpoints returned `404`, so they were rejected. Direct tests against `https://www.truecar.com/graphql` returned JSON and the expected `marketplaceListingSearch` error shape, confirming the endpoint and operation were live but required a runtime consumer session.

## Request Notes

- Warm up once with a TrueCar listings URL such as `https://www.truecar.com/used-cars-for-sale/listings/chevrolet/malibu/`.
- Preserve the `CookieJar` and merged `Set-Cookie` values from the warm-up request.
- Send the GraphQL request with:
  - `authorization-mode: consumer`
  - `x-gql-operation-name: SearchListings`
  - `Origin: https://www.truecar.com`
  - the same session cookies from warm-up
- Keep the same proxy session for warm-up and GraphQL so the session identity is stable.

## Rejected Candidates

- `/abp/api/vehicles/used/listings...`: rejected because live tests returned `404`.
- HTML parsing / embedded page state: rejected as the primary path because the actor should extract from the structured API directly.
- Browser automation: reserved as a last resort only; the implemented actor does not need it for normal API extraction.

## Fields Available

- Listing meta: `id`, `cursor`, `isMultiLocation`, `tcplusEligible`, `distanceRetailing`, `saved`, `partnerPreferred`
- Vehicle core: `vin`, `year`, `make`, `model`, `style`, `trimName`, `mileage`, `condition`, `bodyStyle`
- Vehicle specs: `engine`, `fuelType`, `transmission`, `driveType`, `electricRange`
- Colors and features: `exteriorColor`, `interiorColor`, `keyFeatures`
- MPG: `combined`, `city`, `highway`
- Pricing: `listPrice`, `baseMsrp`, `totalMsrp`, `exclusion`, `discountLabel`, `subTotal`
- Quality and history: `priceQuality`, `accidentCount`, `ownerCount`, `isCleanTitle`
- Dealer and location: `dealership.id`, `dealership.databaseId`, `name`, `parentDealershipName`, `city`, `state`
- Media: gallery image URLs and image dimensions

## Fields Added Over Legacy Output

- `make_slug`, `model_slug`, `make_id`, `model_id`, `style_id`
- `drive_type`, `electric_range`, `body_style`, `certified_pre_owned`
- `base_msrp`, `total_msrp`, `price_exclusion`, `price_discount_label`, `subtotal`
- `price_quality`
- `key_features`, `mpg_city`, `mpg_highway`, `mpg_combined`
- `accident_count`, `owner_count`, `is_clean_title`
- `dealership_id`, `dealership_database_id`, `parent_dealership_name`
- `location_city`, `location_state`, `image_urls`, `image_count`
- `is_multi_location`, `tcplus_eligible`, `distance_retailing`, `is_saved`, `partner_preferred`, `cursor`

## API Score

| Factor | Score |
|---|---:|
| Returns JSON directly | 30 |
| More than 15 unique fields | 25 |
| No login or user API key required | 20 |
| Pagination support | 15 |
| Matches and extends current fields | 10 |

Total score: 100.
