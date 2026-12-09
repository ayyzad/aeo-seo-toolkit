-- Aggregate-only backend export for `npm run singular-paid --backend-csv`.
--
-- TEMPLATE: adapt the table and column names to your own database, then run it in your SQL editor for the
-- exact window of the report ({{START}} and {{END}} are filled in by the command). It must return exactly:
--
--   source,campaign_id,users,clean_users,missing_install_at
--
--   source             the ad network as Singular names it (facebook, google, tiktok ...)
--   campaign_id        the stable ad-platform campaign id your landing URLs carry in utm_id (Singular pcid)
--   users              accounts created from that campaign in the window
--   clean_users        of those, accounts that pass YOUR quality bar today (verified, not flagged as fraud ...)
--   missing_install_at accounts whose install date was absent, so the signup date was used instead
--
-- Aggregates only: keep raw user rows and service credentials out of this repo.
-- Brewline's example schema: app_users(id, created_at, installed_at, status) and
-- signup_sources(user_id, ad_network, campaign_id).

select
  a.ad_network                                                    as source,
  a.campaign_id                                                   as campaign_id,
  count(*)                                                        as users,
  count(*) filter (where u.status = 'verified')                   as clean_users,
  count(*) filter (where u.installed_at is null)                  as missing_install_at
from app_users u
join signup_sources a on a.user_id = u.id
where coalesce(u.installed_at, u.created_at) >= date '{{START}}'
  and coalesce(u.installed_at, u.created_at) <  date '{{END}}' + 1
  and a.campaign_id is not null
group by 1, 2
order by users desc;
