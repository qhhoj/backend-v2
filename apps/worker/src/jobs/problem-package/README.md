# Problem package

A zip with everything that a problem consists of, for its editors (`/api/internal/problems/:code/package`). There is no import.

| Path | Content |
| --- | --- |
| `package.json` | the problem's fields and its test configuration |
| `statements/<language>.md` | the statements as Markdown |
| `statements/uploaded.pdf` | the uploaded statement |
| `statement.<language>.pdf` | rendered statements that were already in the cache |
| `data/` | the test archive and `init.yml` |
| `sources/` | checker, grader, generator and header files |
| `material/` | the uploaded material |

A package holds at most 512 MiB. It is cached until any of its content changes.
