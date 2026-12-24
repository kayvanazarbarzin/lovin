# ZAP baseline — 2026-12-10T13:11:45.886Z

## web-root

| Risk | Alert (plugin) | Count | Example |
|---|---|---|---|
| Medium | Absence of Anti-CSRF Tokens (10202) | 1 | GET http://host.docker.internal:19158/ |
| Medium | CSP: Failure to Define Directive with No Fallback (10055) | 4 | GET http://host.docker.internal:19158/ |
| Medium | CSP: Wildcard Directive (10055) | 4 | GET http://host.docker.internal:19158/ |
| Medium | CSP: script-src unsafe-inline (10055) | 4 | GET http://host.docker.internal:19158/ |
| Medium | CSP: style-src unsafe-inline (10055) | 4 | GET http://host.docker.internal:19158/ |
| Low | Big Redirect Detected (Potential Sensitive Information Leak) (10044) | 1 | GET http://host.docker.internal:19158/ |
| Low | Cookie No HttpOnly Flag (10010) | 1 | GET http://host.docker.internal:19158/ |
| Low | Cross-Origin-Embedder-Policy Header Missing or Invalid (90004) | 1 | GET http://host.docker.internal:19158/ |
| Low | Cross-Origin-Opener-Policy Header Missing or Invalid (90004) | 1 | GET http://host.docker.internal:19158/ |
| Low | Cross-Origin-Resource-Policy Header Missing or Invalid (90004) | 1 | GET http://host.docker.internal:19158/ |
| Low | Permissions Policy Header Not Set (10063) | 1 | GET http://host.docker.internal:19158/ |
| Low | Private IP Disclosure (2) | 1 | GET http://host.docker.internal:19158/ |
| Informational | Modern Web Application (10109) | 4 | GET http://host.docker.internal:19158/ |
| Informational | Non-Storable Content (10049) | 3 | GET http://host.docker.internal:19158/ |
| Informational | Session Management Response Identified (10112) | 2 | GET http://host.docker.internal:19158/ |
| Informational | Storable and Cacheable Content (10049) | 5 | GET http://host.docker.internal:19158/_next/static/chunks/app/layout-bbe7837273032698.js |

## web-styleguide

| Risk | Alert (plugin) | Count | Example |
|---|---|---|---|
| Medium | Absence of Anti-CSRF Tokens (10202) | 1 | GET http://host.docker.internal:19158/ |
| Medium | CSP: Failure to Define Directive with No Fallback (10055) | 5 | GET http://host.docker.internal:19158/ |
| Medium | CSP: Wildcard Directive (10055) | 5 | GET http://host.docker.internal:19158/ |
| Medium | CSP: script-src unsafe-inline (10055) | 5 | GET http://host.docker.internal:19158/ |
| Medium | CSP: style-src unsafe-inline (10055) | 5 | GET http://host.docker.internal:19158/ |
| Low | Big Redirect Detected (Potential Sensitive Information Leak) (10044) | 1 | GET http://host.docker.internal:19158/ |
| Low | Cookie No HttpOnly Flag (10010) | 1 | GET http://host.docker.internal:19158/ |
| Low | Cross-Origin-Embedder-Policy Header Missing or Invalid (90004) | 3 | GET http://host.docker.internal:19158/ |
| Low | Cross-Origin-Opener-Policy Header Missing or Invalid (90004) | 1 | GET http://host.docker.internal:19158/ |
| Low | Cross-Origin-Resource-Policy Header Missing or Invalid (90004) | 1 | GET http://host.docker.internal:19158/ |
| Low | Permissions Policy Header Not Set (10063) | 1 | GET http://host.docker.internal:19158/ |
| Low | Private IP Disclosure (2) | 1 | GET http://host.docker.internal:19158/ |
| Informational | Modern Web Application (10109) | 4 | GET http://host.docker.internal:19158/ |
| Informational | Non-Storable Content (10049) | 5 | GET http://host.docker.internal:19158/ |
| Informational | Session Management Response Identified (10112) | 2 | GET http://host.docker.internal:19158/ |
| Informational | Storable and Cacheable Content (10049) | 5 | GET http://host.docker.internal:19158/_next/static/chunks/570-8faf8357ba19ae27.js |

## api

| Risk | Alert (plugin) | Count | Example |
|---|---|---|---|
| Informational | A Client Error response code was returned by the server (100000) | 288 | DELETE http://host.docker.internal:19203/api/v1/admin/group-mappings/id |
| Informational | Non-Storable Content (10049) | 5 | GET http://host.docker.internal:19203/api/v1/audit/events?cursor=cursor&limit=50&entity_type=entity_type&entity_id=entity_id&actor_id=actor_id&correlation_id=correlation_id&from=from&to=to |
