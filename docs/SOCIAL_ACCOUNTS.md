# Social accounts: Instagram, Facebook, TikTok

The five Social pages (overview, unified inbox, publishing, campaigns, analytics) show **nothing but a Connect prompt until an account is connected**, and then only what the connected networks report. There is no sample data anywhere on them. Nothing is written to the database except the connection itself.

## Who can do what
- `social.view` (Management, Marketing): sees the pages and what the connected accounts report.
- `social.publish` (Management, Marketing): connects, reconnects, disconnects and posts. Anyone else sees "ask someone in Marketing or Management".

## How a connection works
1. **Connect Instagram / Facebook / TikTok** calls `POST /api/orgs/{org}/social/connections/start`, which returns the network's own sign-in address; the browser goes there.
2. The network sends the person back to `/api/integrations/oauth/callback` (the one fixed redirect address, shared with Google and Microsoft). The one-time `state` says it is a social sign-in, so `socialConnectionService.completeSocialConnection` finishes it and the person lands on `/o/{org}/social`.
3. The account is stored in `oauth_connections` (kind `SOCIAL`, no owner: it belongs to the organisation), tokens sealed with `INTEGRATION_ENCRYPTION_KEY` and never returned by any API. One live account per network per organisation; connecting again replaces it.
4. Meta gives about 60 days per token and has no refresh token: the `oauth.refresh` job extends it when under a day is left. TikTok uses its refresh token. A network that refuses the stored access moves the account to **Needs reconnect**, with a Reconnect button.
5. Disconnect tells the network to drop the grant (best effort), wipes the tokens and returns the pages to the Connect prompt.

## What each page shows (from the network, nothing invented)
| Page | Content |
|---|---|
| Overview | One card per network (handle, followers, posts) with Disconnect/Reconnect/Connect, and the latest posts |
| Unified inbox | Comments on recent posts (Instagram, Facebook). Direct messages are not included yet; TikTok shares no comments with apps |
| Publishing | Post now to Facebook (text, optional picture) or Instagram (picture link required); published posts list. TikTok posting needs a separate TikTok audit, so it is off |
| Campaigns | Not available yet: says so |
| Analytics | Followers, recent posts, likes and comments on them, per-account table, best posts |

A figure the network does not give is shown as "n/a", never made up. Reads are cached for two minutes per account.

## What the company must set up (nothing works without it)
Without the keys the Connect button is disabled and says "Not set up yet".

1. **Meta** (Instagram and Facebook): create an app at developers.facebook.com with the Facebook Login use case. Add `${APP_BASE_URL}/api/integrations/oauth/callback` as a valid OAuth redirect URI. Set `META_OAUTH_CLIENT_ID` and `META_OAUTH_CLIENT_SECRET`.
   Permissions requested: Facebook `public_profile, pages_show_list, pages_read_engagement, pages_manage_posts, pages_manage_engagement`; Instagram adds `instagram_basic, instagram_manage_insights, instagram_manage_comments, instagram_content_publish`. People who are admins, developers or testers of the app can use them straight away; for everyone else Meta requires App Review (and Business Verification) before these permissions work. The Instagram account must be a professional (business or creator) account linked to a Facebook Page the person manages.
2. **TikTok**: create an app at developers.tiktok.com with Login Kit and add the redirect URI. Set `TIKTOK_OAUTH_CLIENT_KEY` and `TIKTOK_OAUTH_CLIENT_SECRET`. Scopes requested: `user.info.basic, user.info.profile, user.info.stats, video.list` (TikTok app review applies for production use).
3. `INTEGRATION_ENCRYPTION_KEY` must be set (already needed for mail and calendar).
4. After merging, run `npm run migrate:deploy:direct` then `npm run db:grant-role` against Neon (migrations `20261203090000_social_connections` and `20261203090100_social_connections_unique` only widen two checks and swap one index; no row changes).

## Code
`src/integrations/social/` (types, real Meta and TikTok clients, injectable for tests), `src/services/socialConnectionService.ts`, routes under `src/app/api/orgs/[orgSlug]/social/`, screens in `src/ui/screens/social/`. Tests: `tests/socialConnections.test.ts`, `tests/components/screens/social/social.test.tsx`.
