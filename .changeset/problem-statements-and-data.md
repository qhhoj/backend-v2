---
'qhhoj-backend': patch
---

Problem statements and data:

- A `$$` formula over several lines renders as one formula. Block rules no longer split it.
- A statement save applies to the text that it rendered. A failed save never loses a statement or material file, and the slower of two parallel uploads gets 409.
- The title search finds titles that were stored with separate accent marks.
- `POST /problems/{code}/data/files/generator` is gone. It always refused the file.
- Checker arguments that the judge file cannot hold are refused on save.
- A chunked upload survives a rename of the problem. After a writer is killed, the data can be saved again within 60 seconds instead of 15 minutes.
