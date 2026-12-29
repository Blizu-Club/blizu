# Blizu — versioned platform rules

Current version: `2026-12-29` (PM-63).

The original technical summary (`2026-12-15`, PM-42) has been replaced by the full platform rules in [`shared/charter.ts`](../shared/charter.ts). The UI presents the three sections and requires explicit acceptance. All rules are available in Russian, English and Montenegrin through the UI translation catalog.

The consent flow records the authenticated account, the rules version and the acceptance timestamp. Member-only API endpoints remain unavailable until the active version has been accepted. When publishing changed rules, set `CHARTER_VERSION` in the deployment environment to the new version so prior acceptance does not apply to the changed text.

PM-104 response monitoring applies to the first buyer message in a listing conversation. It counts four hours between 08:00 and 22:00 Montenegro local time. At the third missed deadline within 30 days, the corresponding listing is excluded from the public catalog. Telegram delivery requires a connected bot. Account restrictions and appeals are handled by operators; order disputes are handled by arbiters.

These are platform operating rules. Before public commercial use, the owner should arrange legal review of the rules, their language versions and a separate privacy policy.
