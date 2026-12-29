---
section: Changed
---

- **Copy your store before you first start this build.** It moves the store to schema 56, and an older build then refuses to open it. Quit the server, then run `mkdir -p ~/.voltras/backups && cp ~/.voltras/vmcp.sqlite ~/.voltras/backups/vmcp-before-schema-56.sqlite`. If an older build tells you to delete the file, do not: it holds your training history (VW-1176).
- The store can now record whether a planned weight is one unit's setting or the total of both cables on a shared bar. Plans you already have are marked as not known and keep their numbers. No screen or load changes yet (VW-1176).
- `npm run store -- step-back-to-55` takes a store back for an older build, and empties the planned bar totals that build would misread. See [Go back from schema 56](/guides/troubleshooting#go-back-from-schema-56) (VW-1176).
- A server that cannot open a newer store now says to keep the file, and to update or restore the copy. It used to suggest deleting it (VW-1176).
