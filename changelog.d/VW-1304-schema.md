---
section: Changed
---

- **Copy your store before you first start this build.** It moves the store to schema 57, and an older build then refuses to open it. Quit the server, then run `mkdir -p ~/.voltras/backups && cp ~/.voltras/vmcp.sqlite ~/.voltras/backups/vmcp-before-schema-57.sqlite`. If an older build tells you to delete the file, do not: it holds your training history (VW-1304).
- The store now notes which finished workouts changed, so that a later version can copy them to your other devices. Nothing is sent anywhere yet, and nothing you recorded changes (VW-1304).
