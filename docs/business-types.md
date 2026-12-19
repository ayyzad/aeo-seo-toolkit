# Business types

Every site runs the same loop: question panel, AI answers, search data, ontology graph, ranked actions, ledger.
`siteType` in `sites/<id>/site.config.ts` adds the checks that only matter for some businesses.

| `siteType` | For | Adds |
|---|---|---|
| `website` (default) | SaaS, publishers, services sold online | nothing extra |
| `app` | a mobile app | the App Store and Singular sources, when their keys are set (optional) |
| `local` | a business people visit or call: a café, a clinic, a repair shop | `npm run local-presence` |
| `store` | an online shop | `npm run store-presence` |

No source is required beyond the domain: a site with no app keys simply skips the app steps.

## Local businesses

```ts
siteType: 'local',
local: {
  name: 'Brewline',                 // as listings show it; default displayName
  address: '12 Harbour St, Suite 4', // one line, as the business writes it
  city: 'Leith',
  phone: '0131 555 0100',            // any format: compared on its digits
  mapsQueries: ['espresso machine repair leith', 'coffee shop near leith shore'],
  napPages: ['/', '/contact'],       // optional; default: home plus contact, about, location and visit pages from pages.json
},
```

`npm run local-presence -- --site <id>` fetches each page and checks that it shows the name, the address and the
phone, that it shows no other phone number, and that its LocalBusiness markup agrees. It is free.
Map results for `mapsQueries` (our position, the rivals beside us, review counts) come through Firecrawl;
until they are collected the snapshot records them as `null` and the map rules stay quiet.

Actions it can produce (one per piece of work, as always):

| Tactic | Kind | When |
|---|---|---|
| `nap-fix` | accuracy | a page shows a different number, leaves out the address or phone, or its markup says something else |
| `schema-markup` | page_edit | the home page has no LocalBusiness markup |
| `directory-listing` | outreach | the business is missing from, or below the top three of, the map results for a query (one action carrying every query) |
| `review-request` | outreach | its review count is under half the median of the rivals in the same results |

## Online stores

```ts
siteType: 'store',
store: {
  productPages: ['/products/compact', '/products/duo'], // optional; default: /product(s)/ URLs from pages.json
  shoppingQueries: ['compact espresso machine', 'espresso machine under 500'],
},
```

`npm run store-presence -- --site <id>` fetches each product page and reads its schema.org Product data: name,
image, brand, an identifier (sku, gtin or mpn) and an Offer with price, currency and availability. It is free.
Shopping results for `shoppingQueries` come through Firecrawl, like the map results.

| Tactic | Kind | When |
|---|---|---|
| `schema-markup` | page_edit | a product page has no Product markup, or the markup is missing fields (one action per page) |
| `product-feed` | technical | rivals show in shopping results where the store does not (one action carrying every query) |

## The question panel

Write the panel the same way as for any site (`setup/AGENT-SETUP.md`, step 7), shifted toward how these buyers ask:

- **Local:** "best <category> in <area>", "<category> open now near <landmark>", "is <brand> in <area> any good",
  "who repairs <thing> in <city>", "<brand> opening hours", "<brand> vs <rival> <area>". Name the area in words
  people use; keep at least a third of the questions free of the brand.
- **Store:** "best <product> under <price>", "<product> for <use>", "where to buy <product> in <country>",
  "<brand> <product> review", "<brand> returns policy", "<product A> vs <product B>". Add the store's policies
  (delivery, returns, warranty) to `facts.json`: AI shopping answers get them wrong often.

## Where it runs

Both commands are in the `free` suite and run in the weekly loop when `siteType` matches; other sites skip them.
Their snapshots (`local-snapshots/`, `store-snapshots/`) sync to the database like every other run folder
(docs/neon.md), and `npm run intelligence` turns them into actions.
