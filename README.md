# Truecar Used Car Scraper

Extract used car listings from Truecar for market research, pricing analysis, and inventory tracking. Collect vehicle, pricing, location, history, dealer, and image data with automated pagination and duplicate filtering.

## Features

- **Used vehicle listings** - Collect VIN, make, model, trim, year, mileage, and listing URL.
- **Pricing details** - Capture list price, MSRP values, discounts, and market price quality.
- **Vehicle specifications** - Gather fuel type, transmission, engine, drive type, MPG, colors, and key features.
- **Dealer and location data** - Save dealership names, IDs, city, state, and parent dealership details.
- **Clean output** - Duplicate listings and empty values are filtered before records are saved.

## Use Cases

### Price Monitoring
Track Truecar prices for specific makes and models over time. Use scheduled runs to monitor changes in list price, mileage, and market price quality.

### Inventory Research
Build datasets of available used cars by manufacturer, model, year range, or search URL. Compare supply across locations and dealerships.

## Input Parameters

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `startUrl` | String | No | - | Truecar used car search URL to collect |
| `make` | String | No | `chevrolet` | Vehicle make slug such as `honda` |
| `model` | String | No | `malibu` | Vehicle model slug such as `civic` |
| `year_min` | Integer | No | - | Minimum vehicle year |
| `year_max` | Integer | No | - | Maximum vehicle year |
| `results_wanted` | Integer | No | `20` | Maximum number of listings to collect |
| `proxyConfiguration` | Object | No | Residential proxy | Proxy settings for reliable collection |

## Output Data

Each item can include:

| Field | Type | Description |
|-------|------|-------------|
| `listing_id`, `vin`, `url` | String | Listing identifiers and direct URL |
| `year`, `make`, `model`, `trim`, `style` | String/Number | Vehicle identity and package details |
| `price`, `base_msrp`, `total_msrp`, `price_quality` | Number/String | Pricing and market value signals |
| `mileage`, `condition`, `body_style`, `certified_pre_owned` | Number/String/Boolean | Vehicle condition details |
| `fuel_type`, `transmission`, `engine`, `drive_type` | String | Mechanical specifications |
| `exterior_color`, `interior_color`, `key_features` | String/Array | Color and feature data |
| `mpg_city`, `mpg_highway`, `mpg_combined` | Number | Fuel economy data |
| `accident_count`, `owner_count`, `is_clean_title` | Number/Boolean | History indicators |
| `dealership_name`, `dealership_id`, `location` | String | Seller and location details |
| `image_url`, `image_urls`, `image_count` | String/Array/Number | Listing image data |

## Usage Examples

### Search by Make and Model

```json
{
    "make": "honda",
    "model": "civic",
    "results_wanted": 50
}
```

### Search by Year Range

```json
{
    "make": "toyota",
    "model": "camry",
    "year_min": 2020,
    "year_max": 2023,
    "results_wanted": 100
}
```

### Use a Search URL

```json
{
    "startUrl": "https://www.truecar.com/used-cars-for-sale/listings/tesla/model-3/",
    "results_wanted": 25
}
```

## Sample Output

```json
{
    "listing_id": "Q29uc3VtZXJTdW1tYXJ5TGlzdGluZy0xRzFaRDVTODRFMTYxODkx",
    "vin": "1G1ZD5ST8PF161891",
    "year": 2023,
    "make": "Chevrolet",
    "model": "Malibu",
    "trim": "LT",
    "price": 9495,
    "price_quality": "EXCELLENT",
    "mileage": 99902,
    "location": "Fort Myers, FL",
    "dealership_name": "Carlux Fort Myers",
    "fuel_type": "Gas",
    "transmission": "Automatic",
    "mpg_city": 27,
    "mpg_highway": 35,
    "accident_count": 0,
    "owner_count": 1,
    "is_clean_title": true,
    "image_count": 12,
    "url": "https://www.truecar.com/used-cars-for-sale/listing/1G1ZD5ST8PF161891/"
}
```

## Tips for Best Results

### Use Precise Search Terms
- Use lowercase make and model slugs, such as `ford` and `f-150`.
- Provide a Truecar URL when you need location filters.

## Integrations

- **Google Sheets** - Review prices and inventory in spreadsheets.
- **Airtable** - Build searchable vehicle databases.
- **Zapier** - Send new listings to other tools.
- **Webhooks** - Deliver datasets to your own systems.

## Frequently Asked Questions

### Can I collect listings from a specific location?
Yes. Use a Truecar search URL that already includes the location filter.

### Does the scraper remove duplicate listings?
Yes. Records are deduplicated by VIN or listing ID before they are saved.

### Why are some fields missing?
Some fields are only saved when Truecar provides them for that listing.

### Can I schedule recurring runs?
Yes. Use Apify schedules to monitor inventory and price changes over time.

## Legal Notice

This actor is designed for legitimate data collection. Users are responsible for complying with Truecar terms, privacy rules, and applicable laws.
