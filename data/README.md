# Site data

The site has no server or database. Everything it shows comes from these two files.
Every push rebuilds the site, and the build **fails** if either file has a mistake,
so a bad entry never goes live. Run `npm test` locally to check your edits first.

## program.json

These are Tesla's program details as shown on the site, plus the posting rules.

| Setting | Meaning |
| --- | --- |
| `status` | `live`, `paused` or `ended`. Shown as "Referral Program Live / Paused / Ended". `ended` hides every listing. |
| `reward_amount`, `monthly_limit`, `monthly_max` | The $10 / 15 / $150 figures. |
| `new_rider_reward` | Leave this empty unless Tesla states a reward for new riders. When it's empty, the site omits it. |
| `offer_text`, `where_to_find` | Tesla's wording, and where riders find their link. |
| `terms_url`, `sources` | Official sources, as a list of `{ "label": "...", "url": "https://..." }` entries. |
| `allowed_link_rules` | The official Robotaxi ride-referral link format, e.g. `"example.com/r"`. The forms are `host` or `host/path-prefix`, where `*` matches one path segment. Copy the format from a real link the app shares. Never guess it. |
| `blocked_link_rules` | Tesla vehicle referral formats. These are always refused. |
| `stale_after_days` | Hide a listing whose `confirmed` date is older than this many days. `0` means never. |
| `announcement` | An optional banner shown in the hero. |
| `terms_verified`, `submissions_enabled` | Set both to `true` once the terms are checked and you want to accept new referrals. |

Posting (the "Post your referral" form) opens only when `status` is `live`, both
switches are `true`, and `allowed_link_rules` is not empty. Until then the Submit page
explains what is still missing.

## referrals.json

Each listing is one object:

```json
{
  "referrals": [
    {
      "link": "https://<official-host>/<path>/JANE123",
      "name": "Jane R.",
      "anonymous": false,
      "contributor": "jane-github-username",
      "listed": "2026-12-22",
      "confirmed": "2026-12-22",
      "status": "active",
      "issue": 12
    }
  ]
}
```

- `link`: the referral link exactly as the app shares it, minus tracking tags (`utm_*`, `fbclid`, ...). The build tells you the cleaned form if it differs. It must match `allowed_link_rules`.
- `name`: the public display name, 2–40 letters. Set `"anonymous": true` to show "Anonymous" instead.
- `contributor`: the submitter's GitHub username. It enforces one listing per person.
- `listed`: the date first listed. It's used for the "Newest" sort, so keep it when a link is edited.
- `confirmed`: the date the contributor last confirmed the link still works.
- `status`: `active` or `paused`. To remove a listing, delete the entry.
- `issue`: optional, the GitHub issue number the request came from.

### Handling requests

People use GitHub issue forms. The Submit page and each card's Report button link to them.

- **New referral:** check that the link is the person's own Robotaxi ride referral link, add an entry, push, then close the issue.
- **Change request** (edit, pause, confirm, remove): only accept it from the same GitHub account as `contributor`.
- **Report:** check the listing, then remove the entry or close the report.

The order on the site is a fair rotation computed from `contributor`. There's no paid or owner priority, and the position in this file doesn't matter.
