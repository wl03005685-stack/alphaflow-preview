# 00406A public third-party backup

The user authorized independent intake on 2026-11-05 and authorized publishing
it as a labeled backup on 2026-11-25 without waiting for official cross-checks.
The existing host launcher invokes it at most once every six hours, with one
public page request and no retries. Failure preserves previous valid data and
does not stop official collection.

Complete holdings and raw evidence remain under state/third-party-00406A/.
The publisher reparses saved raw responses, validates the complete table and
hash, and puts a separate sequence in tracking-data.json.thirdPartyHoldings.
The main page uses it for holdings and raw share differences; same-date official
records have priority. Official history, cost models and backtests are unchanged.

The source display date and user-requested display-minus-one-calendar-day rule
are shown separately. This is a provisional mapping, not a source-confirmed
holdings date. Weekend and official-content conflicts remain visible flags.
A future source date is rejected while its original response is saved.
Missing fund assets and units stay null; stock market values must never be used
as fund net assets. Zero-weight rows with shares are retained.

The old two-day trial remains paused. This uses the existing host launcher and
creates no extra schedule. Credentials and raw runtime records are excluded
from source packages.
