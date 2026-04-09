## Selected API
- Endpoint: `https://www.truecar.com/graphql`
- Method: `POST`
- Auth: No user login or API key required. Requires first-party session cookies from a normal TrueCar page request.
- Pagination: `first` + `offset` on `marketplaceListingSearch`
- Main operation used: `SearchListings`

### Request Notes
- Warm up once with:
  - `GET https://www.truecar.com/used-cars-for-sale/listings/...`
  - capture `Set-Cookie` values (notably `_abp_auth_p`, `_abp_auth_s`)
- Then call GraphQL with:
  - header `authorization-mode: consumer`
  - header `x-gql-operation-name: SearchListings`
  - `Cookie` header from warm-up response

### Resilience Notes
- Use a sticky Apify proxy session for the warm-up request and the subsequent GraphQL call so both requests stay on the same IP identity.
- If GraphQL responds with HTML instead of JSON, recover from the listing page's embedded `__NEXT_DATA__` / `__APOLLO_STATE__` payload and continue pagination from that state.
- If both HTTP paths are challenged, use a Firefox browser warm-up on the same proxy session to obtain TrueCar auth cookies and recover the embedded listing state before retrying API extraction.

### Fields Available (API)
- Listing meta: `id`, `cursor`, `isMultiLocation`, `tcplusEligible`, `distanceRetailing`, `saved`, `partnerPreferred`
- Vehicle core: `vin`, `year`, `make`, `model`, `style`, `trimName`, `mileage`, `condition`, `bodyStyle`
- Vehicle specs: `engine`, `fuelType`, `transmission`, `driveType`, `electricRange`
- Colors/features: `exteriorColor`, `interiorColor`, `keyFeatures`
- MPG: `combined`, `city`, `highway`
- Pricing: `listPrice`, `baseMsrp`, `totalMsrp`, `exclusion`, `discountLabel`, `subTotal`
- Quality/history: `priceQuality`, `accidentCount`, `ownerCount`, `isCleanTitle`
- Dealer/location: `dealership id`, `databaseId`, `name`, `parentDealershipName`, `city`, `state`
- Media: all available image URLs + dimensions by requesting a high gallery cap with `galleryImages(galleryImagesCount: 50)` and saving every returned edge

### Fields Previously Missing in Actor (Now Added)
- `make_slug`, `model_slug`, `make_id`, `model_id`, `style_id`
- `drive_type`, `electric_range`, `body_style`, `certified_pre_owned`
- `base_msrp`, `total_msrp`, `price_exclusion`, `price_discount_label`, `subtotal`
- `price_quality`
- `key_features`, `mpg_city`, `mpg_highway`, `mpg_combined`
- `accident_count`, `owner_count`, `is_clean_title`
- `dealership_id`, `dealership_database_id`, `parent_dealership_name`
- `location_city`, `location_state`, `image_urls`, `image_count`
- `is_multi_location`, `tcplus_eligible`, `distance_retailing`, `is_saved`, `partner_preferred`, `cursor`

### Field Count Comparison
- Previous actor output: ~18 primary fields
- New API output: ~45+ fields

### API Scoring
- Returns JSON directly: `+30`
- More than 15 unique fields: `+25`
- No login/API key required: `+20`
- Built-in pagination support: `+15`
- Extends existing output fields: `+10`

**Total score: 100**
