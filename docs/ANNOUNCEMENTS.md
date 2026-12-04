# Announcements

The public feed is at `/app/announcements`; each published announcement has a
detail page at `/app/announcements/{slug}`. Public pages read published records
from MongoDB and keep the existing safe Markdown renderer. No announcement is
seeded, so the feed stays empty until an administrator publishes one.

## Manage an announcement

All lifecycle endpoints require the normal session cookie and the
`X-Reodite-User` header. The current MongoDB `User.role` must include admin bit
`1`. The server checks the database role on every request. Grant and revoke that
bit only through trusted database access; the app has no role-management screen
or command.

Create a draft with `POST /api/admin/announcements`:

```json
{
  "slug": "campus-update",
  "title": "A campus update",
  "date": "2026-10-13",
  "summary": "A short preview for the feed.",
  "author": "Reodite team",
  "content": "## Details\n\nWrite the announcement in Markdown."
}
```

The create payload requires all six fields and uses `application/json`. Slugs
must contain lowercase alphanumeric segments separated by single hyphens; they
cannot change after creation. Dates must be real `YYYY-MM-DD` calendar dates.
The API accepts request bodies up to 64 KiB and Markdown bodies up to 48 KiB. It
rejects unknown fields.

Edit selected fields with `PATCH /api/admin/announcements/{slug}` using
`application/json`:

```json
{
  "summary": "An updated preview."
}
```

The patch must contain at least one editable field. Omitted fields stay
unchanged. Slug, status, timestamps, and actor identity are server-controlled.

Publish a draft with `POST /api/admin/announcements/{slug}/publish`; unpublish a
published record with `POST /api/admin/announcements/{slug}/unpublish`. These
action endpoints take no request body. Repeated or invalid transitions return
HTTP 409. An unpublished record can be published again; `publishedAt` then
records the latest publication time. Unpublishing retains the record in
MongoDB.

## Responses and errors

- Create returns HTTP 201 with the saved draft and lifecycle fields.
- Edit and lifecycle actions return HTTP 200 with the saved record.
- Invalid input returns HTTP 400; unsupported content type returns HTTP 415.
- Oversized request bodies return HTTP 413; timed-out bodies return HTTP 408.
- Missing or invalid sessions return HTTP 401; accounts without admin bit `1`
  return HTTP 403.
- Unknown slugs return HTTP 404; duplicate slugs and invalid transitions return
  HTTP 409.
- Unexpected database failures return a generic HTTP 500 response.

Public list and detail pages expose published records only. Draft and
unpublished records return the existing not-found behavior on public detail
routes. The old `/app/pulse/announcements` paths do not redirect to the new
routes.
