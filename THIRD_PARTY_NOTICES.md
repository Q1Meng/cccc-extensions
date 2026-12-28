# Third-Party Notices

This repository is licensed under the Apache License, Version 2.0 (see `LICENSE`), and builds on or includes the following third-party components:

1. **CCCC (`ChesterRa/cccc`)**
   - Upstream repository: https://github.com/ChesterRa/cccc
   - License: Apache License, Version 2.0
   - The `cccc/extensions/` patch layers target upstream `ChesterRa/cccc` release `v0.4.91` and do not redistribute upstream source archives directly.

2. **OpenAI `tiktoken` (`o200k_base` BPE vocabulary)**
   - Used in `magpie/magpie-context-guard/o200k.js` for local zero-dependency token counting.
   - License: MIT License (see `magpie/magpie-context-guard/LICENSE-tiktoken.txt`).
