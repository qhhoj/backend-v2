---
'qhhoj-backend': minor
---

A signup becomes a member of its organization at activation: until then it takes no place, is not counted and is not listed. When the organization filled up meanwhile, the account is activated without the membership, and `organizationFull` in the answer of `POST /auth/activate` says so. The stored member numbers are counted again once.
