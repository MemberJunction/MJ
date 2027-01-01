# @memberjunction/ai-cli

## 6.3.0-edge.9

### Minor Changes

- bb702c3: Flow agents are treated as graphs that run with data, not as agents people chat with.
  - New Flow agents default to `InvocationMode: 'Sub-Agent'`, and the Flow agents MJ ships are set to it, so they are no longer offered in the chat agent picker, @mentions or agent discovery. The Workflows page, schedules, record triggers, parent agents and the CLI still run them, and an author's explicit `Any` is kept.
  - A Flow that runs on the task-graph dispatcher now receives the payload it was started with. It used to be dropped, so a scheduled Flow's starting payload reached none of its steps. The Workflows page's Run dialog now sends its starting payload as the run's payload (and still as its data).
  - A dispatched prompt step can read the run's data by name (`{{ email }}`), as an in-run one could, so the first prompt of a record-triggered Flow can see the record.
  - A Flow's prompts read the same data whether the Flow runs inside an agent run or on the task-graph dispatcher: `payload` and `_CURRENT_PAYLOAD` can both be read by field and print as JSON, and a prompt-bodied `ForEach` or `While` receives its item as a value rather than as text.
  - `mj ai agents run` takes `--payload '<json>'` or `--payload-file <path>`, so a Flow can be run with its inputs and no prompt.
  - Agent Manager and the citizen-builder template now put a Loop agent in front of a Flow when people should start it from chat.

### Patch Changes

- df02284: `mj ai agents run --timeout` is now enforced; it was accepted and ignored. When it elapses the run is cancelled, and the command exits with an error that names the run. The documented default is five minutes, so pass a larger `--timeout` for an agent that takes longer.
- Updated dependencies [86b37a2]
- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [b50cb91]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [d131c0f]
- Updated dependencies [6eaf076]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [2fb1a39]
- Updated dependencies [e4faf5f]
- Updated dependencies [6a6b684]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [9031c11]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [0fc1764]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [b70c735]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff750f8]
- Updated dependencies [48ba4c7]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [84c62db]
- Updated dependencies [c9e096d]
  - @memberjunction/ai-agents@6.3.0-edge.9
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core-entities-server@6.3.0-edge.9
  - @memberjunction/core-actions@6.3.0-edge.9
  - @memberjunction/ai-core-plus@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/ai-anthropic@6.3.0-edge.9
  - @memberjunction/generic-database-provider@6.3.0-edge.9
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.9
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.9
  - @memberjunction/ai-prompts@6.3.0-edge.9
  - @memberjunction/ai-openai@6.3.0-edge.9
  - @memberjunction/config@6.3.0-edge.9
  - @memberjunction/actions@6.3.0-edge.9
  - @memberjunction/ai@6.3.0-edge.9
  - @memberjunction/ai-betty@6.3.0-edge.9
  - @memberjunction/ai-betty-bot@6.3.0-edge.9
  - @memberjunction/ai-cerebras@6.3.0-edge.9
  - @memberjunction/ai-groq@6.3.0-edge.9
  - @memberjunction/ai-mistral@6.3.0-edge.9
  - @memberjunction/dynamic-packages@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 89b1eeb: Add PostgreSQL support (including SSL and token auth) and clean pool teardown to `@memberjunction/ai-cli`, await action execution log persistence before provider shutdown, and allow runtime CLI commands (`mj queue *` and `mj ai *`) to authenticate with `DB_USERNAME`/`DB_PASSWORD` (`DB_USER` is accepted as an alias) without requiring `CODEGEN_DB_*` credentials. These commands send the user identity that row-level security policies check, keep running when PostgreSQL drops an idle connection, and refuse to mix the runtime and CodeGen logins. `mj ai` follows `dbEncrypt` and `dbTrustServerCertificate` on SQL Server, where it used to always trust the server certificate. The `mj.config.cjs` in the MJ repo turns an unset `DB_TRUST_SERVER_CERTIFICATE` into `false`, as `mj migrate` does, so a server with a self-signed certificate now needs `DB_TRUST_SERVER_CERTIFICATE=1`; the error says so.
- Updated dependencies [d0ba4d4]
- Updated dependencies [e1de6f8]
- Updated dependencies [7e0a44c]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [60cb5c3]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [89b1eeb]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies
- Updated dependencies [83519f0]
- Updated dependencies [fb0e6b1]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [86c367b]
- Updated dependencies [a62e908]
- Updated dependencies [7870f5f]
- Updated dependencies [f185101]
- Updated dependencies [7feeea1]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [f10b54c]
- Updated dependencies [e47b858]
- Updated dependencies [c83d105]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [f226e57]
- Updated dependencies [07f701b]
- Updated dependencies [b3db50e]
- Updated dependencies [7e8675f]
- Updated dependencies [a44b618]
- Updated dependencies [ce90e62]
- Updated dependencies [235b9fe]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [c693312]
- Updated dependencies [eb9c69d]
- Updated dependencies [8d4c404]
- Updated dependencies [f860b76]
- Updated dependencies [326b44a]
- Updated dependencies [3ec436f]
- Updated dependencies [cd5a96a]
- Updated dependencies [cab949c]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [8408e88]
- Updated dependencies [64b76a9]
- Updated dependencies [77e8490]
- Updated dependencies [e0e6006]
- Updated dependencies [b7002ac]
- Updated dependencies [8618012]
- Updated dependencies [5460078]
- Updated dependencies [1e44a3f]
- Updated dependencies [f8c18e0]
- Updated dependencies [5695bf3]
- Updated dependencies [c0e888f]
- Updated dependencies [05c4a9f]
- Updated dependencies [0d53669]
- Updated dependencies [e0b6b7c]
- Updated dependencies [86708c2]
- Updated dependencies [e041051]
- Updated dependencies [22a2db3]
  - @memberjunction/ai-agents@6.3.0-edge.8
  - @memberjunction/ai-core-plus@6.3.0-edge.8
  - @memberjunction/ai-prompts@6.3.0-edge.8
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/core-entities-server@6.3.0-edge.8
  - @memberjunction/ai@6.3.0-edge.8
  - @memberjunction/core-actions@6.3.0-edge.8
  - @memberjunction/generic-database-provider@6.3.0-edge.8
  - @memberjunction/postgresql-dataprovider@6.3.0-edge.8
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.8
  - @memberjunction/ai-anthropic@6.3.0-edge.8
  - @memberjunction/ai-mistral@6.3.0-edge.8
  - @memberjunction/ai-groq@6.3.0-edge.8
  - @memberjunction/ai-openai@6.3.0-edge.8
  - @memberjunction/actions@6.3.0-edge.8
  - @memberjunction/ai-betty@6.3.0-edge.8
  - @memberjunction/ai-betty-bot@6.3.0-edge.8
  - @memberjunction/ai-cerebras@6.3.0-edge.8
  - @memberjunction/config@6.3.0-edge.8
  - @memberjunction/dynamic-packages@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [08ca097]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [820e9c0]
- Updated dependencies [ab2d896]
- Updated dependencies [931edf2]
- Updated dependencies [bc3a0b8]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [6856ece]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [c4d4cf1]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [8c84f53]
- Updated dependencies [f3daadc]
- Updated dependencies [6866395]
- Updated dependencies [9289779]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [0d93e87]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [a8a7f80]
- Updated dependencies [6ca8d5d]
- Updated dependencies [3668d44]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [42f4c6a]
- Updated dependencies [f64e92d]
- Updated dependencies [5b7ece6]
- Updated dependencies [e2c3f43]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [ae0b66c]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [29987c6]
- Updated dependencies [d374cd5]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/ai@6.3.0-edge.7
  - @memberjunction/ai-openai@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ai-prompts@6.3.0-edge.7
  - @memberjunction/ai-core-plus@6.3.0-edge.7
  - @memberjunction/core-entities-server@6.3.0-edge.7
  - @memberjunction/generic-database-provider@6.3.0-edge.7
  - @memberjunction/core-actions@6.3.0-edge.7
  - @memberjunction/ai-agents@6.3.0-edge.7
  - @memberjunction/actions@6.3.0-edge.7
  - @memberjunction/ai-groq@6.3.0-edge.7
  - @memberjunction/ai-cerebras@6.3.0-edge.7
  - @memberjunction/ai-anthropic@6.3.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.7
  - @memberjunction/ai-betty@6.3.0-edge.7
  - @memberjunction/ai-betty-bot@6.3.0-edge.7
  - @memberjunction/ai-mistral@6.3.0-edge.7
  - @memberjunction/dynamic-packages@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [fb4c0ed]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [d953084]
- Updated dependencies [9455f9c]
- Updated dependencies [57a3e8c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [9db0caf]
- Updated dependencies [d8116b5]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [2e247ea]
- Updated dependencies [57a3e8c]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [e055a4f]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [cb8024b]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/generic-database-provider@6.3.0-edge.6
  - @memberjunction/ai@6.3.0-edge.6
  - @memberjunction/ai-prompts@6.3.0-edge.6
  - @memberjunction/core-entities-server@6.3.0-edge.6
  - @memberjunction/ai-core-plus@6.3.0-edge.6
  - @memberjunction/ai-agents@6.3.0-edge.6
  - @memberjunction/core-actions@6.3.0-edge.6
  - @memberjunction/ai-betty@6.3.0-edge.6
  - @memberjunction/ai-betty-bot@6.3.0-edge.6
  - @memberjunction/ai-openai@6.3.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.6
  - @memberjunction/actions@6.3.0-edge.6
  - @memberjunction/ai-anthropic@6.3.0-edge.6
  - @memberjunction/ai-cerebras@6.3.0-edge.6
  - @memberjunction/ai-groq@6.3.0-edge.6
  - @memberjunction/ai-mistral@6.3.0-edge.6
  - @memberjunction/dynamic-packages@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- 30e7f45: Fix AI Prompt Run saves failing for UI, Developer and Integration users (MJ#7634). Row-level security hides standalone prompt runs from these roles while letting them insert one, so a prompt run saved as the user was inserted, could not be read back ("no rows returned from SQL"), and every retry hit the primary key. Prompt-run log rows are now written as the system user through the new `GetPromptRunLogEntityObject` (`@memberjunction/ai-core-plus`); `UserID` still records who ran the prompt, and what each user may read is unchanged. A new source guard (`PromptRunWriterCompliance`, part of `check:guards` and CI's Source guards job) fails any server code that builds a prompt run to write with a bare `GetEntityObject`. Loads of an existing prompt run by a caller-supplied ID (the realtime usage, message and finalize updates) stay on the caller's identity, so permissions and RLS still refuse a run the caller does not own, and a `Metadata` wrapper passed as the provider is unwrapped so parallel-child and judge runs also resolve the system user.
- Updated dependencies [d1ee189]
- Updated dependencies [fb118b7]
- Updated dependencies [cdbe74b]
- Updated dependencies [eab6c5c]
- Updated dependencies [7bb2acf]
- Updated dependencies [fda9063]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [a5ca48e]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [3efcd0c]
- Updated dependencies [5623123]
- Updated dependencies [3889157]
- Updated dependencies [ed2e38b]
- Updated dependencies [69ab07b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/generic-database-provider@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/core-actions@6.3.0-edge.5
  - @memberjunction/ai@6.3.0-edge.5
  - @memberjunction/core-entities-server@6.3.0-edge.5
  - @memberjunction/ai-agents@6.3.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.5
  - @memberjunction/ai-core-plus@6.3.0-edge.5
  - @memberjunction/ai-prompts@6.3.0-edge.5
  - @memberjunction/actions@6.3.0-edge.5
  - @memberjunction/ai-anthropic@6.3.0-edge.5
  - @memberjunction/ai-betty@6.3.0-edge.5
  - @memberjunction/ai-betty-bot@6.3.0-edge.5
  - @memberjunction/ai-cerebras@6.3.0-edge.5
  - @memberjunction/ai-groq@6.3.0-edge.5
  - @memberjunction/ai-mistral@6.3.0-edge.5
  - @memberjunction/ai-openai@6.3.0-edge.5
  - @memberjunction/dynamic-packages@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [662eb16]
- Updated dependencies [5a7e203]
- Updated dependencies [b1d94ee]
- Updated dependencies [2206a9d]
- Updated dependencies [cf964fe]
- Updated dependencies [e0a9b18]
- Updated dependencies [89d161b]
- Updated dependencies [63a0a01]
- Updated dependencies [44c3aa4]
- Updated dependencies [2ae81c7]
- Updated dependencies [d9e5bb0]
- Updated dependencies [432accc]
- Updated dependencies [029bb81]
- Updated dependencies [568b9e2]
- Updated dependencies [8600c9c]
- Updated dependencies [24fdcd5]
- Updated dependencies [1b0908b]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [1ea9250]
- Updated dependencies [9ccfb50]
- Updated dependencies [d14a61c]
- Updated dependencies [bed927d]
- Updated dependencies [de214d8]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [b09a7c5]
- Updated dependencies [05b3c73]
- Updated dependencies [f262f8e]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [b473051]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [7322840]
- Updated dependencies [0a2afc0]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [c42ab64]
- Updated dependencies [5a9518a]
- Updated dependencies [32469cb]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [e384333]
- Updated dependencies [a1b86fd]
- Updated dependencies [b122654]
- Updated dependencies [26982e7]
- Updated dependencies [ada1a82]
- Updated dependencies [628b0c5]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [89009c8]
- Updated dependencies [87241a9]
- Updated dependencies [191bae5]
- Updated dependencies [b770f6c]
- Updated dependencies [a116cdc]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [f6745b1]
- Updated dependencies [1bcdb52]
- Updated dependencies [2e9a707]
- Updated dependencies [68eebaa]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [e82070d]
- Updated dependencies [f5cef60]
- Updated dependencies [3d6d905]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [ed086a0]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [a02f882]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [590017c]
- Updated dependencies [35a7a9b]
- Updated dependencies [395ee43]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [070a396]
- Updated dependencies [840d915]
- Updated dependencies [d8eb1cf]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [25291eb]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [07f49b8]
- Updated dependencies [29f39b5]
- Updated dependencies [e531f28]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [9d8af7d]
- Updated dependencies [0cea10e]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [54f98c8]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [5119df4]
- Updated dependencies [8902dfc]
- Updated dependencies [3ffb4e4]
- Updated dependencies [9a42cb2]
- Updated dependencies [7b46cd2]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/core-entities-server@6.3.0-edge.4
  - @memberjunction/ai-agents@6.3.0-edge.4
  - @memberjunction/core-actions@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/ai-core-plus@6.3.0-edge.4
  - @memberjunction/ai-prompts@6.3.0-edge.4
  - @memberjunction/generic-database-provider@6.3.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.4
  - @memberjunction/ai@6.3.0-edge.4
  - @memberjunction/ai-openai@6.3.0-edge.4
  - @memberjunction/ai-groq@6.3.0-edge.4
  - @memberjunction/ai-mistral@6.3.0-edge.4
  - @memberjunction/actions@6.3.0-edge.4
  - @memberjunction/ai-anthropic@6.3.0-edge.4
  - @memberjunction/ai-betty@6.3.0-edge.4
  - @memberjunction/ai-betty-bot@6.3.0-edge.4
  - @memberjunction/ai-cerebras@6.3.0-edge.4
  - @memberjunction/dynamic-packages@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- 4a27c7b: Harden Citizen Agent Builder runtime, OpenApp installation against edge/prerelease builds, and AI CLI audit and execution tooling:
  - **OpenApp Engine & Installer**: Evaluate prerelease MJ versions (such as `6.3.0-edge.3`) cleanly against `mjVersionRange` and dependency ranges; resolve the newest MJ-compatible published tag instead of defaulting remote installs to git `HEAD` (while supporting explicit `--version HEAD`); configure `shamefully-hoist=true` in standalone pnpm workspaces so MJExplorer Vite resolves transitive OpenApp imports; and probe active API/Explorer HTTP endpoints during `mj doctor` instead of emitting false port-conflict warnings.
  - **Citizen Builder Workspace & `mj agent init`**: Target distributed MJ releases without running full `mj codegen`; add anti-restart-loop failure hold with root-cause preservation to prevent exhausting GitHub anonymous API rate limits; auto-provision a read-only SQL login (`DB_READ_ONLY_USERNAME`/`DB_READ_ONLY_PASSWORD`) for Explorer Chat ad-hoc queries; supervise MJAPI and MJExplorer under `pm2-runtime` with Docker `/healthcheck` and `Cache-Control: no-cache` headers; bind-mount `CAPABILITIES.md` and emit schema/view/field metadata in `generate-capabilities.sh`; include root and child `.mj-sync.json` files in promotion packaging docs; and guard Docker auto-start and system memory checks in `mj agent init`.
  - **AI CLI, Personas, MetadataSync & Templates**: Flush piped stdout and close the MJ provider cleanly before CLI exit to prevent large JSON output truncation; suppress progress output on stdout in `--format json` mode; include full cost rollups, token counts, actions, step statuses, and `PromptRun` traces in `mj ai audit` and `ExecutionLogger`; prevent unassigned text agents from inheriting voice-only model fallback personas (`Shimmer`); treat warnings-only `mj sync push` validation as non-failing in the progress spinner; and downgrade non-fatal template parameter warnings from `LogError` to `LogStatus`.

- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [746f69d]
- Updated dependencies [8cf37fa]
- Updated dependencies [4984822]
- Updated dependencies [a122940]
- Updated dependencies [f493540]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [87d85c0]
- Updated dependencies [b399524]
- Updated dependencies [d1db07c]
- Updated dependencies [bc966ce]
- Updated dependencies [2ec5505]
- Updated dependencies [42f4bda]
- Updated dependencies [66ef76e]
- Updated dependencies [758370f]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [7a2f253]
- Updated dependencies [66c73a9]
- Updated dependencies [a47d519]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [4a27c7b]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [09041a8]
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [f386d68]
- Updated dependencies [5f12dcd]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [45773bc]
- Updated dependencies [1ff8a97]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [005b4e6]
- Updated dependencies [20ae080]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/ai-core-plus@6.3.0-edge.3
  - @memberjunction/core-entities-server@6.3.0-edge.3
  - @memberjunction/ai-agents@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/ai@6.3.0-edge.3
  - @memberjunction/ai-openai@6.3.0-edge.3
  - @memberjunction/ai-anthropic@6.3.0-edge.3
  - @memberjunction/core-actions@6.3.0-edge.3
  - @memberjunction/ai-groq@6.3.0-edge.3
  - @memberjunction/ai-cerebras@6.3.0-edge.3
  - @memberjunction/ai-mistral@6.3.0-edge.3
  - @memberjunction/actions@6.3.0-edge.3
  - @memberjunction/generic-database-provider@6.3.0-edge.3
  - @memberjunction/ai-prompts@6.3.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.3
  - @memberjunction/ai-betty@6.3.0-edge.3
  - @memberjunction/ai-betty-bot@6.3.0-edge.3
  - @memberjunction/dynamic-packages@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [ea470d1]
- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [061fa06]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [916fe91]
- Updated dependencies [e6b15b9]
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [1b3ae5f]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [29f6a8b]
- Updated dependencies [17406fc]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [d6c032f]
- Updated dependencies [7df9dfd]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [31f66b3]
- Updated dependencies [f3e942f]
- Updated dependencies [59afb5f]
- Updated dependencies [9499d4b]
- Updated dependencies [8369c1c]
- Updated dependencies [d635ec5]
- Updated dependencies [5f514f2]
- Updated dependencies [18a02db]
- Updated dependencies [3d5adab]
- Updated dependencies [d74bfbb]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [6757289]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [d498eb9]
- Updated dependencies [447f7fa]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
- Updated dependencies [9fa004a]
  - @memberjunction/core-actions@6.3.0-edge.2
  - @memberjunction/ai-agents@6.3.0-edge.2
  - @memberjunction/ai-core-plus@6.3.0-edge.2
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core-entities-server@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/ai@6.3.0-edge.2
  - @memberjunction/ai-openai@6.3.0-edge.2
  - @memberjunction/actions@6.3.0-edge.2
  - @memberjunction/generic-database-provider@6.3.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.2
  - @memberjunction/ai-prompts@6.3.0-edge.2
  - @memberjunction/ai-anthropic@6.3.0-edge.2
  - @memberjunction/ai-betty@6.3.0-edge.2
  - @memberjunction/ai-betty-bot@6.3.0-edge.2
  - @memberjunction/ai-cerebras@6.3.0-edge.2
  - @memberjunction/ai-groq@6.3.0-edge.2
  - @memberjunction/ai-mistral@6.3.0-edge.2
  - @memberjunction/dynamic-packages@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [1be3915]
- Updated dependencies [ae69eec]
- Updated dependencies [2b07be4]
- Updated dependencies [019fd49]
- Updated dependencies [8e41e43]
- Updated dependencies [1618217]
- Updated dependencies [a1d83dc]
- Updated dependencies [367a259]
- Updated dependencies [49731ee]
- Updated dependencies [b5c4a3c]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [a1c367b]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [236ecf3]
- Updated dependencies [3abebb3]
- Updated dependencies [b076358]
- Updated dependencies [f064047]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [804537f]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [c67470e]
- Updated dependencies [16a66fc]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [31c2439]
- Updated dependencies [9d82caa]
- Updated dependencies [4262206]
- Updated dependencies [0aff9f9]
- Updated dependencies [0fcfce3]
- Updated dependencies [f53f828]
- Updated dependencies [eb27e92]
- Updated dependencies [cd8e5e5]
- Updated dependencies [346a8d6]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [116cb9a]
- Updated dependencies [1864853]
- Updated dependencies [d1bf1c9]
- Updated dependencies [c17c7be]
- Updated dependencies [442014c]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [7ad8b8a]
- Updated dependencies [9066253]
- Updated dependencies [e781aec]
- Updated dependencies [1197598]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [31c2439]
- Updated dependencies [687393c]
  - @memberjunction/actions@6.3.0-edge.1
  - @memberjunction/core-entities-server@6.3.0-edge.1
  - @memberjunction/ai-core-plus@6.3.0-edge.1
  - @memberjunction/ai-agents@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/core-actions@6.3.0-edge.1
  - @memberjunction/ai-prompts@6.3.0-edge.1
  - @memberjunction/ai@6.3.0-edge.1
  - @memberjunction/ai-anthropic@6.3.0-edge.1
  - @memberjunction/ai-mistral@6.3.0-edge.1
  - @memberjunction/ai-groq@6.3.0-edge.1
  - @memberjunction/ai-openai@6.3.0-edge.1
  - @memberjunction/generic-database-provider@6.3.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.1
  - @memberjunction/ai-betty@6.3.0-edge.1
  - @memberjunction/ai-betty-bot@6.3.0-edge.1
  - @memberjunction/ai-cerebras@6.3.0-edge.1
  - @memberjunction/dynamic-packages@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- 2bf6237: Polish Citizen Agent Builder Docker runtime, audit CLI, and inactive credential decryption:
  - Fix `mj ai audit agent-run --list` (`FormatRunList`) to handle plain objects returned by `ResultType: 'simple'` when formatting as JSON, and safely normalize `Date | string` step timestamps in `AgentAuditService`.
  - Pass `-w /workspace` in `citizen-builder/scripts/query-run-history.sh` and `citizen-builder/scripts/sync-metadata.sh` so container CLI commands always resolve `/workspace/mj.config.cjs`.
  - Pass `API_PORT` and `EXPLORER_PORT` into the `mj` container, sync `GRAPHQL_URI` and `GRAPHQL_WS_URI` in MJExplorer's environment files when `API_PORT` is non-default, and display actual host ports in the container startup banner.
  - Cap SQL Server container memory (`MSSQL_MEMORY_LIMIT_MB`, default `3072`), run `mjapi` and `mjexplorer` directly under PM2 in `apps/MJAPI` and `apps/MJExplorer` so OOM exits are not masked by `turbo`, and add `globalPassThroughEnv` to `distribution.turbo.json`.
  - Suppress false-alarm `LogError` messages when decrypting fields on explicitly inactive rows (`IsActive === false` or `0`) in `GenericDatabaseProvider`.
- Updated dependencies [2cc0cb9]
- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [2bf6237]
- Updated dependencies [a01e840]
- Updated dependencies [6555a44]
- Updated dependencies [3c4de2b]
- Updated dependencies [5850233]
- Updated dependencies [a0079ce]
- Updated dependencies [0ebebfe]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [3f95ef5]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [0693b9b]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [2aa1c10]
- Updated dependencies [70b5e38]
- Updated dependencies [755b210]
- Updated dependencies [7eff627]
- Updated dependencies [b5df80e]
- Updated dependencies [28cec7d]
- Updated dependencies [b9fda3f]
- Updated dependencies [9c4f458]
- Updated dependencies [b68d388]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [07b7840]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
- Updated dependencies [36ddd08]
  - @memberjunction/ai-agents@6.3.0-edge.0
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/generic-database-provider@6.3.0-edge.0
  - @memberjunction/core-actions@6.3.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.3.0-edge.0
  - @memberjunction/core-entities-server@6.3.0-edge.0
  - @memberjunction/actions@6.3.0-edge.0
  - @memberjunction/ai-core-plus@6.3.0-edge.0
  - @memberjunction/ai@6.3.0-edge.0
  - @memberjunction/ai-openai@6.3.0-edge.0
  - @memberjunction/ai-prompts@6.3.0-edge.0
  - @memberjunction/ai-anthropic@6.3.0-edge.0
  - @memberjunction/ai-betty@6.3.0-edge.0
  - @memberjunction/ai-betty-bot@6.3.0-edge.0
  - @memberjunction/ai-cerebras@6.3.0-edge.0
  - @memberjunction/ai-groq@6.3.0-edge.0
  - @memberjunction/ai-mistral@6.3.0-edge.0
  - @memberjunction/dynamic-packages@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 281724a: Round 2 Citizen Agent Builder feedback fixes and local development JWT auth provider (`local`):
  - **Local Development Mock/Test JWT Auth (`local`)**: Added `LocalDevProvider` in `@memberjunction/auth-providers`, `/auth/dev-login` and `/auth/dev-users` endpoints in `@memberjunction/server` backed by `MagicLinkKeyManager` RS256 signing, `MJLocalDevProvider` in `@memberjunction/ng-auth-services`, and `AuthProvider: "local"` support in `@memberjunction/installer`. Enforced strict security guards: server startup refuses to boot if `MJ_DEV_AUTH_ENABLED=true` when `NODE_ENV=production`, and `/auth/dev-login` / `/auth/dev-users` reject any non-localhost request (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `Sec-Fetch-Site: cross-site`, `Host`, `Origin`, `Referer`, and socket remote address).
  - **Single-Tarball OpenApp Archive Download**: Updated `GitHubClient` in `@memberjunction/open-app-engine` to download and extract `.sql` migrations from a single repository `.tar.gz` archive stream (`downloadTarballArchive`) instead of per-directory and per-file Contents/Blob API calls, avoiding anonymous GitHub API rate limits and large-file truncation.
  - **Flow Agent & CLI Execution Fixes**: Enabled in-process `inRun` execution for Flow agents when no `AgentStepNode` task handler is registered, populated `userMessage` and `payload` in Flow prompt step context, supported multiple starting steps and join deferral, added `--prompt-file` (`-f`) to `mj ai agents run`, and wired `ClientClauseScreen` entity-view authorization for ad-hoc queries in `@memberjunction/ai-cli`.
  - **Query Action Output & Truncation**: Updated `RunStoredQueryAction` and `RunAdhocQueryAction` in `@memberjunction/core-actions` to populate structured `Results`, `RowCount`, and `TotalRowCount` output parameters, raised default `ColumnMaxLength` to `500`, and appended `...[truncated]` when values are truncated.
  - **Citizen Builder Template & Turbo Pass-Through**: Updated `citizen-builder` starter template to default to `Loop` agents, bind Docker host ports to `127.0.0.1`, pass `AI_VENDOR_API_KEY__*` and `MJ_*` through `turbo.json`, auto-select free host ports and unique `COMPOSE_PROJECT_NAME` in `mj agent init`, and added `AI_TURBO_ENV_PASSTHROUGH` doctor check in `@memberjunction/installer`.

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [3b0e8db]
- Updated dependencies [0d81c53]
- Updated dependencies [abf8778]
- Updated dependencies [0cc6b08]
- Updated dependencies [622f166]
- Updated dependencies [68bb7e4]
- Updated dependencies [ca853fc]
- Updated dependencies [f555162]
- Updated dependencies [54f6563]
- Updated dependencies [043f418]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [96d6ec2]
- Updated dependencies [fd780a9]
- Updated dependencies [305c429]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [d17de94]
- Updated dependencies [7ada797]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [3fbda62]
- Updated dependencies [eaa9455]
- Updated dependencies [ff00d60]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [a50948e]
- Updated dependencies [2552b1e]
- Updated dependencies [25bb295]
- Updated dependencies [432cb73]
- Updated dependencies [3080e83]
- Updated dependencies [4c6a28b]
- Updated dependencies [c93c0f8]
- Updated dependencies [6c36fb6]
- Updated dependencies [293c316]
- Updated dependencies [b518dfa]
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [52b9fd5]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [35012c0]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [37891d3]
- Updated dependencies [155aa45]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [15a4333]
- Updated dependencies [d2db108]
- Updated dependencies [48f77ea]
- Updated dependencies [dfe40a4]
- Updated dependencies [1da00cb]
- Updated dependencies [d43d86e]
- Updated dependencies [666c4e6]
- Updated dependencies [b699a37]
- Updated dependencies [bd0ee83]
- Updated dependencies [fd2a410]
- Updated dependencies [0dbd455]
- Updated dependencies [a3539d2]
- Updated dependencies [dde482c]
- Updated dependencies [e8b240f]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [a4b23b7]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [660ef45]
- Updated dependencies [961d529]
- Updated dependencies [5e4205c]
- Updated dependencies [10c2311]
- Updated dependencies [5da3ad2]
- Updated dependencies [d26183d]
- Updated dependencies [8f370b3]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [7be1684]
- Updated dependencies [db50c6b]
- Updated dependencies [afc1e0e]
- Updated dependencies [21f9e15]
- Updated dependencies [1090caa]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [6849b00]
- Updated dependencies [67f6c85]
- Updated dependencies [ac9b00b]
- Updated dependencies [eb3a8d3]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [b1a656b]
- Updated dependencies [953086f]
- Updated dependencies [a9344ad]
- Updated dependencies [e8e6cd6]
- Updated dependencies [142d524]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [672b4c6]
- Updated dependencies [f3c6161]
- Updated dependencies [0e5ad68]
- Updated dependencies [35ffb95]
- Updated dependencies [5148534]
- Updated dependencies [d29b5c2]
- Updated dependencies [c261eb8]
- Updated dependencies [59e32e0]
- Updated dependencies [50ba290]
- Updated dependencies [ffb3c0f]
- Updated dependencies [d122a41]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [3023468]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [32fedd8]
- Updated dependencies [ce1a5c3]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [aaf74ca]
- Updated dependencies [a65dfb8]
- Updated dependencies [7110019]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [b03a928]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0d61b53]
- Updated dependencies [0ab85d7]
- Updated dependencies [9d1eb6a]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [432fe69]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [683f652]
- Updated dependencies [26c0178]
- Updated dependencies [e3db74f]
- Updated dependencies [594f2e0]
- Updated dependencies [914e6ff]
- Updated dependencies [4889fb2]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [d665a6e]
- Updated dependencies [7316ac3]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [896334a]
- Updated dependencies [861cbf0]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [0c68021]
- Updated dependencies [5fed75a]
- Updated dependencies [e51ce8a]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [1cb1d52]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [1d43161]
- Updated dependencies [bbca6b6]
- Updated dependencies [f3fa01e]
- Updated dependencies [0a75bb2]
- Updated dependencies [f26084f]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [542795b]
- Updated dependencies [95e5dd9]
- Updated dependencies [3276daa]
- Updated dependencies [0a27507]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [a0db1fb]
- Updated dependencies [96c44bf]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [7110019]
- Updated dependencies [f2a4171]
- Updated dependencies [e482249]
- Updated dependencies [37e2f6b]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [29b6ec3]
- Updated dependencies [0b406e8]
- Updated dependencies [1141164]
- Updated dependencies [44faf83]
- Updated dependencies [230cdad]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [10ba687]
- Updated dependencies [f34cbef]
- Updated dependencies [ecc5658]
- Updated dependencies [8bac4d6]
- Updated dependencies [575bfae]
- Updated dependencies [c018cb9]
- Updated dependencies [80905a1]
- Updated dependencies [d0cea53]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [35d3c95]
- Updated dependencies [cf6aee6]
- Updated dependencies [7e72c86]
- Updated dependencies [dbc3462]
- Updated dependencies [b545842]
- Updated dependencies [0cc6b08]
- Updated dependencies [a17a228]
- Updated dependencies [6b08ebf]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [db1528d]
- Updated dependencies [a9614be]
- Updated dependencies [89a5b59]
- Updated dependencies [2cd8411]
- Updated dependencies [8ec184d]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [7177e09]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [24ddecc]
- Updated dependencies [45359c6]
- Updated dependencies [d7e95b9]
- Updated dependencies [373b180]
- Updated dependencies [6b0de38]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [5dc3752]
- Updated dependencies [8420f36]
- Updated dependencies [8ed4049]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [5e21f50]
- Updated dependencies [72dd65c]
- Updated dependencies [8b90b41]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [e78341e]
- Updated dependencies [7e57b48]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [a66f4b0]
- Updated dependencies [196160a]
- Updated dependencies [afe9eb4]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [1d29837]
- Updated dependencies [14e2a3a]
- Updated dependencies [006a5e7]
- Updated dependencies [ba61c0b]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [801036d]
- Updated dependencies [7408dbb]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [808c8c8]
- Updated dependencies [8c120db]
- Updated dependencies [351ba9f]
- Updated dependencies [57096ab]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [bb33c77]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [f2f6f4b]
- Updated dependencies [a28ce42]
- Updated dependencies [17a4137]
- Updated dependencies [bc0e36f]
- Updated dependencies [e1942c7]
- Updated dependencies [b4afc13]
- Updated dependencies [2ca8690]
- Updated dependencies [74d44e1]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [b2a9ba1]
- Updated dependencies [539dfe3]
- Updated dependencies [7e57b48]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [c4645bc]
- Updated dependencies [72e082b]
- Updated dependencies [5b41d48]
- Updated dependencies [bdea87a]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [091e7ea]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [3d633ed]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [3204a32]
- Updated dependencies [4840fff]
- Updated dependencies [ec97ad4]
- Updated dependencies [3cb20c0]
- Updated dependencies [0e5a4cd]
- Updated dependencies [e962151]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [b653746]
- Updated dependencies [7b543fb]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [b8a9e5e]
- Updated dependencies [ced8414]
- Updated dependencies [8389c99]
- Updated dependencies [2854a2e]
- Updated dependencies [03c085c]
- Updated dependencies [28df136]
- Updated dependencies [d2ccfef]
- Updated dependencies [6b487b8]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [666c4e6]
- Updated dependencies [c4993f3]
- Updated dependencies [fc3da91]
- Updated dependencies [49e0bd8]
  - @memberjunction/generic-database-provider@6.2.0
  - @memberjunction/sqlserver-dataprovider@6.2.0
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/ai-agents@6.2.0
  - @memberjunction/ai-prompts@6.2.0
  - @memberjunction/ai@6.2.0
  - @memberjunction/core-actions@6.2.0
  - @memberjunction/ai-core-plus@6.2.0
  - @memberjunction/actions@6.2.0
  - @memberjunction/ai-openai@6.2.0
  - @memberjunction/ai-anthropic@6.2.0
  - @memberjunction/core-entities-server@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/ai-groq@6.2.0
  - @memberjunction/ai-betty@6.2.0
  - @memberjunction/dynamic-packages@6.2.0
  - @memberjunction/ai-cerebras@6.2.0
  - @memberjunction/ai-betty-bot@6.2.0
  - @memberjunction/ai-mistral@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [e69634e]
- Updated dependencies [db1528d]
- Updated dependencies [373b180]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/core-entities-server@6.2.0-edge.8
  - @memberjunction/generic-database-provider@6.2.0-edge.8
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.8
  - @memberjunction/actions@6.2.0-edge.8
  - @memberjunction/core-actions@6.2.0-edge.8
  - @memberjunction/ai-core-plus@6.2.0-edge.8
  - @memberjunction/ai-agents@6.2.0-edge.8
  - @memberjunction/ai-prompts@6.2.0-edge.8
  - @memberjunction/ai@6.2.0-edge.8
  - @memberjunction/ai-anthropic@6.2.0-edge.8
  - @memberjunction/ai-betty@6.2.0-edge.8
  - @memberjunction/ai-betty-bot@6.2.0-edge.8
  - @memberjunction/ai-cerebras@6.2.0-edge.8
  - @memberjunction/ai-groq@6.2.0-edge.8
  - @memberjunction/ai-mistral@6.2.0-edge.8
  - @memberjunction/ai-openai@6.2.0-edge.8
  - @memberjunction/dynamic-packages@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- Updated dependencies [54f6563]
- Updated dependencies [1419ba7]
- Updated dependencies [305c429]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [e8b240f]
- Updated dependencies [91cba84]
- Updated dependencies [a6a4656]
- Updated dependencies [8f370b3]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [b1a656b]
- Updated dependencies [953086f]
- Updated dependencies [f4cd5fb]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [896334a]
- Updated dependencies [4c0eaec]
- Updated dependencies [bc0503a]
- Updated dependencies [bbca6b6]
- Updated dependencies [6779eed]
- Updated dependencies [0b406e8]
- Updated dependencies [f34cbef]
- Updated dependencies [c018cb9]
- Updated dependencies [397ae9a]
- Updated dependencies [cf6aee6]
- Updated dependencies [89a5b59]
- Updated dependencies [d7e95b9]
- Updated dependencies [6b0de38]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [7b543fb]
- Updated dependencies [b0b2cc9]
  - @memberjunction/ai-agents@6.2.0-edge.7
  - @memberjunction/core-actions@6.2.0-edge.7
  - @memberjunction/actions@6.2.0-edge.7
  - @memberjunction/ai-openai@6.2.0-edge.7
  - @memberjunction/ai-anthropic@6.2.0-edge.7
  - @memberjunction/ai-core-plus@6.2.0-edge.7
  - @memberjunction/core-entities-server@6.2.0-edge.7
  - @memberjunction/ai@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/generic-database-provider@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/ai-prompts@6.2.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.7
  - @memberjunction/ai-betty@6.2.0-edge.7
  - @memberjunction/ai-betty-bot@6.2.0-edge.7
  - @memberjunction/ai-cerebras@6.2.0-edge.7
  - @memberjunction/ai-groq@6.2.0-edge.7
  - @memberjunction/ai-mistral@6.2.0-edge.7
  - @memberjunction/dynamic-packages@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- 281724a: Round 2 Citizen Agent Builder feedback fixes and local development JWT auth provider (`local`):
  - **Local Development Mock/Test JWT Auth (`local`)**: Added `LocalDevProvider` in `@memberjunction/auth-providers`, `/auth/dev-login` and `/auth/dev-users` endpoints in `@memberjunction/server` backed by `MagicLinkKeyManager` RS256 signing, `MJLocalDevProvider` in `@memberjunction/ng-auth-services`, and `AuthProvider: "local"` support in `@memberjunction/installer`. Enforced strict security guards: server startup refuses to boot if `MJ_DEV_AUTH_ENABLED=true` when `NODE_ENV=production`, and `/auth/dev-login` / `/auth/dev-users` reject any non-localhost request (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `Sec-Fetch-Site: cross-site`, `Host`, `Origin`, `Referer`, and socket remote address).
  - **Single-Tarball OpenApp Archive Download**: Updated `GitHubClient` in `@memberjunction/open-app-engine` to download and extract `.sql` migrations from a single repository `.tar.gz` archive stream (`downloadTarballArchive`) instead of per-directory and per-file Contents/Blob API calls, avoiding anonymous GitHub API rate limits and large-file truncation.
  - **Flow Agent & CLI Execution Fixes**: Enabled in-process `inRun` execution for Flow agents when no `AgentStepNode` task handler is registered, populated `userMessage` and `payload` in Flow prompt step context, supported multiple starting steps and join deferral, added `--prompt-file` (`-f`) to `mj ai agents run`, and wired `ClientClauseScreen` entity-view authorization for ad-hoc queries in `@memberjunction/ai-cli`.
  - **Query Action Output & Truncation**: Updated `RunStoredQueryAction` and `RunAdhocQueryAction` in `@memberjunction/core-actions` to populate structured `Results`, `RowCount`, and `TotalRowCount` output parameters, raised default `ColumnMaxLength` to `500`, and appended `...[truncated]` when values are truncated.
  - **Citizen Builder Template & Turbo Pass-Through**: Updated `citizen-builder` starter template to default to `Loop` agents, bind Docker host ports to `127.0.0.1`, pass `AI_VENDOR_API_KEY__*` and `MJ_*` through `turbo.json`, auto-select free host ports and unique `COMPOSE_PROJECT_NAME` in `mj agent init`, and added `AI_TURBO_ENV_PASSTHROUGH` doctor check in `@memberjunction/installer`.

### Patch Changes

- Updated dependencies [622f166]
- Updated dependencies [68bb7e4]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [35012c0]
- Updated dependencies [d43d86e]
- Updated dependencies [cc41d33]
- Updated dependencies [281724a]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [e8e6cd6]
- Updated dependencies [142d524]
- Updated dependencies [0ff7523]
- Updated dependencies [0ff7523]
- Updated dependencies [a65dfb8]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [96c44bf]
- Updated dependencies [1141164]
- Updated dependencies [dae1d31]
- Updated dependencies [10ba687]
- Updated dependencies [4c97994]
- Updated dependencies [8ec184d]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [c4645bc]
- Updated dependencies [5b41d48]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
- Updated dependencies [ced8414]
  - @memberjunction/ai-core-plus@6.2.0-edge.6
  - @memberjunction/ai-agents@6.2.0-edge.6
  - @memberjunction/core-actions@6.2.0-edge.6
  - @memberjunction/ai@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/core-entities-server@6.2.0-edge.6
  - @memberjunction/generic-database-provider@6.2.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.6
  - @memberjunction/ai-anthropic@6.2.0-edge.6
  - @memberjunction/ai-prompts@6.2.0-edge.6
  - @memberjunction/actions@6.2.0-edge.6
  - @memberjunction/ai-openai@6.2.0-edge.6
  - @memberjunction/ai-groq@6.2.0-edge.6
  - @memberjunction/ai-cerebras@6.2.0-edge.6
  - @memberjunction/dynamic-packages@6.2.0-edge.6
  - @memberjunction/ai-betty@6.2.0-edge.6
  - @memberjunction/ai-betty-bot@6.2.0-edge.6
  - @memberjunction/ai-mistral@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- Updated dependencies [3b0e8db]
- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [fd780a9]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [52b9fd5]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [d26183d]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [db50c6b]
- Updated dependencies [afc1e0e]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [a9344ad]
- Updated dependencies [d29b5c2]
- Updated dependencies [0ab85d7]
- Updated dependencies [9d1eb6a]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [542795b]
- Updated dependencies [db39145]
- Updated dependencies [a0db1fb]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [fcc3f03]
- Updated dependencies [230cdad]
- Updated dependencies [7e72c86]
- Updated dependencies [0cc6b08]
- Updated dependencies [4e4c82d]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [a9614be]
- Updated dependencies [8420f36]
- Updated dependencies [72dd65c]
- Updated dependencies [1d29837]
- Updated dependencies [006a5e7]
- Updated dependencies [ba61c0b]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [2ca8690]
- Updated dependencies [74d44e1]
- Updated dependencies [c7d1170]
- Updated dependencies [79d4f27]
- Updated dependencies [5f707d1]
- Updated dependencies [091e7ea]
- Updated dependencies [3cb20c0]
- Updated dependencies [8389c99]
- Updated dependencies [03c085c]
- Updated dependencies [dc38250]
  - @memberjunction/generic-database-provider@6.2.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.5
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/ai-agents@6.2.0-edge.5
  - @memberjunction/ai-prompts@6.2.0-edge.5
  - @memberjunction/ai@6.2.0-edge.5
  - @memberjunction/ai-core-plus@6.2.0-edge.5
  - @memberjunction/actions@6.2.0-edge.5
  - @memberjunction/core-actions@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/core-entities-server@6.2.0-edge.5
  - @memberjunction/ai-anthropic@6.2.0-edge.5
  - @memberjunction/ai-betty@6.2.0-edge.5
  - @memberjunction/ai-betty-bot@6.2.0-edge.5
  - @memberjunction/ai-cerebras@6.2.0-edge.5
  - @memberjunction/ai-groq@6.2.0-edge.5
  - @memberjunction/ai-mistral@6.2.0-edge.5
  - @memberjunction/ai-openai@6.2.0-edge.5
  - @memberjunction/dynamic-packages@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- Updated dependencies [96d6ec2]
- Updated dependencies [a709bb6]
- Updated dependencies [d17de94]
- Updated dependencies [7ada797]
- Updated dependencies [432cb73]
- Updated dependencies [293c316]
- Updated dependencies [155aa45]
- Updated dependencies [6cd23e1]
- Updated dependencies [51634e7]
- Updated dependencies [1d6e3e8]
- Updated dependencies [de2dc2f]
- Updated dependencies [1da00cb]
- Updated dependencies [b699a37]
- Updated dependencies [bd0ee83]
- Updated dependencies [fd2a410]
- Updated dependencies [0dbd455]
- Updated dependencies [dde482c]
- Updated dependencies [a4b23b7]
- Updated dependencies [49f26d9]
- Updated dependencies [961d529]
- Updated dependencies [10c2311]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [bb3028a]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [0a7c255]
- Updated dependencies [32fedd8]
- Updated dependencies [fcf8e1c]
- Updated dependencies [d86bcbc]
- Updated dependencies [aaf74ca]
- Updated dependencies [432fe69]
- Updated dependencies [4889fb2]
- Updated dependencies [b2441c3]
- Updated dependencies [69e19c5]
- Updated dependencies [7316ac3]
- Updated dependencies [8ef5e86]
- Updated dependencies [596855c]
- Updated dependencies [fdf6669]
- Updated dependencies [4c682c1]
- Updated dependencies [f325baa]
- Updated dependencies [0c68021]
- Updated dependencies [08a4cfc]
- Updated dependencies [b09fe34]
- Updated dependencies [95e5dd9]
- Updated dependencies [0a27507]
- Updated dependencies [ecc5658]
- Updated dependencies [8bac4d6]
- Updated dependencies [08b3d7b]
- Updated dependencies [35d3c95]
- Updated dependencies [dbc3462]
- Updated dependencies [5a3de97]
- Updated dependencies [0d0ba18]
- Updated dependencies [b6fcb30]
- Updated dependencies [f73e192]
- Updated dependencies [7177e09]
- Updated dependencies [8704df6]
- Updated dependencies [5345e3d]
- Updated dependencies [1ea4085]
- Updated dependencies [975948b]
- Updated dependencies [22c9074]
- Updated dependencies [88b85fc]
- Updated dependencies [45359c6]
- Updated dependencies [aee2d53]
- Updated dependencies [5dc3752]
- Updated dependencies [8ed4049]
- Updated dependencies [6c8798b]
- Updated dependencies [f0c78c3]
- Updated dependencies [5e21f50]
- Updated dependencies [35ed7b5]
- Updated dependencies [d0df5a1]
- Updated dependencies [d853bf8]
- Updated dependencies [e293b68]
- Updated dependencies [02bb563]
- Updated dependencies [a66f4b0]
- Updated dependencies [afe9eb4]
- Updated dependencies [90829e3]
- Updated dependencies [57096ab]
- Updated dependencies [aac148b]
- Updated dependencies [f2f6f4b]
- Updated dependencies [a28ce42]
- Updated dependencies [bc0e36f]
- Updated dependencies [e1942c7]
- Updated dependencies [d2cb42e]
- Updated dependencies [cbddadb]
- Updated dependencies [bdea87a]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [b653746]
- Updated dependencies [57fea6a]
- Updated dependencies [b8a9e5e]
- Updated dependencies [d2ccfef]
- Updated dependencies [6b487b8]
  - @memberjunction/ai-agents@6.2.0-edge.4
  - @memberjunction/ai-core-plus@6.2.0-edge.4
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/ai@6.2.0-edge.4
  - @memberjunction/core-entities-server@6.2.0-edge.4
  - @memberjunction/generic-database-provider@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ai-prompts@6.2.0-edge.4
  - @memberjunction/dynamic-packages@6.2.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.4
  - @memberjunction/ai-openai@6.2.0-edge.4
  - @memberjunction/core-actions@6.2.0-edge.4
  - @memberjunction/actions@6.2.0-edge.4
  - @memberjunction/ai-anthropic@6.2.0-edge.4
  - @memberjunction/ai-betty@6.2.0-edge.4
  - @memberjunction/ai-betty-bot@6.2.0-edge.4
  - @memberjunction/ai-cerebras@6.2.0-edge.4
  - @memberjunction/ai-groq@6.2.0-edge.4
  - @memberjunction/ai-mistral@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [3023468]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [0a75bb2]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [b545842]
- Updated dependencies [24ddecc]
- Updated dependencies [279b93e]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [801036d]
- Updated dependencies [bea2386]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [72e082b]
- Updated dependencies [28c92e0]
- Updated dependencies [3204a32]
- Updated dependencies [4840fff]
- Updated dependencies [ec97ad4]
- Updated dependencies [28df136]
- Updated dependencies [49e0bd8]
  - @memberjunction/ai@6.2.0-edge.3
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/core-entities-server@6.2.0-edge.3
  - @memberjunction/generic-database-provider@6.2.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.3
  - @memberjunction/core-actions@6.2.0-edge.3
  - @memberjunction/ai-agents@6.2.0-edge.3
  - @memberjunction/ai-prompts@6.2.0-edge.3
  - @memberjunction/ai-anthropic@6.2.0-edge.3
  - @memberjunction/ai-openai@6.2.0-edge.3
  - @memberjunction/ai-core-plus@6.2.0-edge.3
  - @memberjunction/ai-betty@6.2.0-edge.3
  - @memberjunction/ai-betty-bot@6.2.0-edge.3
  - @memberjunction/ai-cerebras@6.2.0-edge.3
  - @memberjunction/ai-groq@6.2.0-edge.3
  - @memberjunction/ai-mistral@6.2.0-edge.3
  - @memberjunction/actions@6.2.0-edge.3
  - @memberjunction/dynamic-packages@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [ca853fc]
- Updated dependencies [f555162]
- Updated dependencies [043f418]
- Updated dependencies [e97d95c]
- Updated dependencies [ff3097d]
- Updated dependencies [79279f2]
- Updated dependencies [3fbda62]
- Updated dependencies [eaa9455]
- Updated dependencies [ff00d60]
- Updated dependencies [2552b1e]
- Updated dependencies [660ef45]
- Updated dependencies [21f9e15]
- Updated dependencies [28fdf22]
- Updated dependencies [4248fb3]
- Updated dependencies [672b4c6]
- Updated dependencies [f3c6161]
- Updated dependencies [0e5ad68]
- Updated dependencies [35ffb95]
- Updated dependencies [5148534]
- Updated dependencies [50ba290]
- Updated dependencies [ffb3c0f]
- Updated dependencies [0adaf76]
- Updated dependencies [ce1a5c3]
- Updated dependencies [513e608]
- Updated dependencies [ef43cf3]
- Updated dependencies [b03a928]
- Updated dependencies [b44c7cf]
- Updated dependencies [0d61b53]
- Updated dependencies [26c0178]
- Updated dependencies [594f2e0]
- Updated dependencies [861cbf0]
- Updated dependencies [705ab4e]
- Updated dependencies [e51ce8a]
- Updated dependencies [96daca8]
- Updated dependencies [aa912ca]
- Updated dependencies [f3fa01e]
- Updated dependencies [3276daa]
- Updated dependencies [d0cea53]
- Updated dependencies [7e57b48]
- Updated dependencies [e78341e]
- Updated dependencies [7e57b48]
- Updated dependencies [14e2a3a]
- Updated dependencies [5986939]
- Updated dependencies [200e634]
- Updated dependencies [7408dbb]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [808c8c8]
- Updated dependencies [bb33c77]
- Updated dependencies [7e57b48]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
  - @memberjunction/ai-agents@6.2.0-edge.2
  - @memberjunction/ai-core-plus@6.2.0-edge.2
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/ai@6.2.0-edge.2
  - @memberjunction/ai-prompts@6.2.0-edge.2
  - @memberjunction/ai-openai@6.2.0-edge.2
  - @memberjunction/ai-groq@6.2.0-edge.2
  - @memberjunction/core-actions@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/core-entities-server@6.2.0-edge.2
  - @memberjunction/generic-database-provider@6.2.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.2
  - @memberjunction/actions@6.2.0-edge.2
  - @memberjunction/ai-anthropic@6.2.0-edge.2
  - @memberjunction/ai-betty@6.2.0-edge.2
  - @memberjunction/ai-betty-bot@6.2.0-edge.2
  - @memberjunction/ai-cerebras@6.2.0-edge.2
  - @memberjunction/ai-mistral@6.2.0-edge.2
  - @memberjunction/dynamic-packages@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [15a4333]
- Updated dependencies [48f77ea]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [5da3ad2]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [c261eb8]
- Updated dependencies [520bd09]
- Updated dependencies [520bd09]
- Updated dependencies [307da67]
- Updated dependencies [7110019]
- Updated dependencies [a7da50b]
- Updated dependencies [1d43161]
- Updated dependencies [7110019]
- Updated dependencies [f2a4171]
- Updated dependencies [e482249]
- Updated dependencies [37e2f6b]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
- Updated dependencies [351ba9f]
- Updated dependencies [c4993f3]
  - @memberjunction/ai@6.2.0-edge.1
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/ai-agents@6.2.0-edge.1
  - @memberjunction/ai-core-plus@6.2.0-edge.1
  - @memberjunction/ai-prompts@6.2.0-edge.1
  - @memberjunction/core-entities-server@6.2.0-edge.1
  - @memberjunction/ai-betty@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/actions@6.2.0-edge.1
  - @memberjunction/ai-anthropic@6.2.0-edge.1
  - @memberjunction/ai-cerebras@6.2.0-edge.1
  - @memberjunction/ai-groq@6.2.0-edge.1
  - @memberjunction/core-actions@6.2.0-edge.1
  - @memberjunction/dynamic-packages@6.2.0-edge.1
  - @memberjunction/generic-database-provider@6.2.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.1
  - @memberjunction/ai-betty-bot@6.2.0-edge.1
  - @memberjunction/ai-mistral@6.2.0-edge.1
  - @memberjunction/ai-openai@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- Updated dependencies [abf8778]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [b518dfa]
- Updated dependencies [37891d3]
- Updated dependencies [666c4e6]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [e3db74f]
- Updated dependencies [a8be410]
- Updated dependencies [b87e4ac]
- Updated dependencies [d665a6e]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [575bfae]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [2cd8411]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [b2a9ba1]
- Updated dependencies [8a5d2c0]
- Updated dependencies [3d633ed]
- Updated dependencies [e962151]
- Updated dependencies [2c590b0]
- Updated dependencies [666c4e6]
- Updated dependencies [fc3da91]
  - @memberjunction/ai-agents@6.2.0-edge.0
  - @memberjunction/core-actions@6.2.0-edge.0
  - @memberjunction/ai@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/ai-prompts@6.2.0-edge.0
  - @memberjunction/ai-core-plus@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/generic-database-provider@6.2.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.2.0-edge.0
  - @memberjunction/ai-openai@6.2.0-edge.0
  - @memberjunction/actions@6.2.0-edge.0
  - @memberjunction/core-entities-server@6.2.0-edge.0
  - @memberjunction/ai-anthropic@6.2.0-edge.0
  - @memberjunction/ai-betty-bot@6.2.0-edge.0
  - @memberjunction/ai-cerebras@6.2.0-edge.0
  - @memberjunction/ai-groq@6.2.0-edge.0
  - @memberjunction/ai-mistral@6.2.0-edge.0
  - @memberjunction/dynamic-packages@6.2.0-edge.0

## 6.1.0

### Patch Changes

- cffd286: Fix five gaps in the agent-first CLI work, found in review.

  **`-f` works again on `mj test *`.** Widening `--format` to the canonical vocabulary had
  swapped in a flag with no short form, so `mj test run -f json` — and the same on `list`,
  `history`, `compare`, `validate`, `suite`, and `regression compare` — started failing with
  "Nonexistent flag". Widening the accepted _values_ must not narrow the accepted
  _spellings_; `-f` is restored on all seven. The `mj ai` family deliberately keeps no `-f`:
  `--format` is new there, and `mj ai audit agent-run` already spends `-f` on `--file`.

  **`mj ai agents run --chat` no longer hangs when spawned.** It went straight into an stdin
  REPL without passing through the interactivity guard. It now refuses up front — before
  loading the AI services — and points at `--prompt`, which does work headlessly.

  **`mj install` fails before it writes anything.** The guard lived in the prompt handler, so
  a non-interactive install got as far as scaffolding files and only then hit the version
  picker it could not answer. A preflight check now refuses at the start, leaving the target
  directory untouched. Relatedly, the CLI no longer registers its interactive prompt bridge
  under `--yes`: it was racing the engine's own auto-resolver safety net and could turn a
  working headless install into an exit(1).

  **Machine output stays machine-readable.** `mj ai actions run --dry-run` printed coloured
  prose regardless of `--format`, and an empty `mj ai agents list` / `actions list` returned
  the sentence "No agents found." even under `--format=json`, which no JSON parser accepts.
  The dry run now renders through the resolved formatter, and an empty list is `[]` in json
  mode while keeping the readable sentence for humans.

  **`mj sync file-reset` validates before it connects.** It opened a database connection and
  loaded the sync engine before checking whether `--sections` or `--all` was supplied, so a
  run missing them paid for a full connection just to be told which flag to pass. All input
  resolution now happens first.

- 574008d: Make the `mj` CLI agent-first, following the model the ElevenLabs CLI adopted.

  **Prompting now follows the terminal.** A command prompts when stdin and stdout are both
  TTYs — so nothing changes for a human — and does not when either is piped, when a CI
  environment variable is set, or when `TERM=dumb`. In those cases a command that needs a
  value it wasn't given fails immediately naming the flag that supplies it, instead of
  blocking on stdin forever. Previously `mj sync init` had four prompts and no escape flags
  at all, and `mj install --legacy` had two dozen; both hung an agent indefinitely. Override
  the detection with the global `--interactive` / `--no-interactive`, or pin it for a session
  with `MJ_CLI_INTERACTIVE`.

  **Output follows the pipe.** With no explicit `--format`, a non-TTY stdout resolves to
  `json` and all decorative chrome (banner, spinners, color) is suppressed — no flag
  required. `MJ_CLI_FORMAT` pins the format for a shell session.

  **One `--format` spelling CLI-wide.** `mj test *` (`console|json|markdown`) and `mj ai *`
  (`compact|json|table`) now also accept the canonical `--format text|json|md`. Every
  existing value keeps working, and an explicit legacy value still wins over inference.

  **`mj usage` covers the whole CLI.** The tier-1 domain map went from 3 domains to 23, and
  every domain now has a `mj <domain> usage` page. Entries for commands that aren't
  `BaseCLIPlugin` plugins are derived from oclif's own manifest at runtime, so they cannot
  drift; only the per-domain runtime budget is hand-maintained.

  **Richer result envelope.** `MJCLIResult` now carries a `version` field (stamped on every
  serialized result) and `MJCLIResultError` gains machine-readable `code` and actionable
  `suggestion` fields. JSON output is compact when piped and pretty on a terminal.

  Behavioral change: a command that used to prompt when spawned or piped now fails with an
  actionable error instead of hanging. Interactive use at a terminal is unchanged.
  `mj sync init` gains `--setup-entity`, `--entity`, `--dir`, and `--overwrite` to make it
  fully scriptable.

- 07cb22e: Fix `$`-sequence corruption in `String.prototype.replace` calls carrying runtime data (#3171).

  `replace(search, replacement)` treats `$$`, `$&`, `` $` ``, `$'` and `$1`–`$99` as metacharacters when `replacement` is a **string**. Every site below passed runtime data there, so a `$` in that data was silently executed rather than inserted. The `$&`/`` $` ``/`$'` forms are worse than value corruption: they splice surrounding text _into_ the value. All are fixed by passing a replacement **function**, whose return value is used literally.
  - **`@memberjunction/installer` — corrupted secrets (highest impact).** Re-running `mj install` syncs the root `.env` into MJAPI's. A DB password containing `$&` had the _stale_ MJAPI password spliced into it; ``$` `` spliced in the preceding `.env` line. The result was a wrong secret written to disk with no error, surfacing later as "MJAPI can't connect". Only the replace branch was affected — fresh installs (append branch, string concatenation) were always correct, which is why this survived. Also fixes the `newUserSetup` block (embeds user name/email) and the `mjRepoVersion` and Explorer `environment.ts` patchers.
  - **`@memberjunction/core` — rewritten RLS predicates.** `RowLevelSecurityFilterInfo.MarkupFilterText` substitutes user properties, magic-link scope and `{{Acting*}}` tokens into row-level-security filters. A `$` in any of them rewrote the predicate — the exact outcome the neighbouring `'`-escaping exists to prevent. This feeds `GetEffectiveRowFilterWhereClause`, used across RunView reads, Create and Update. Also fixes organic-key `Custom` normalization, which builds a SQL `WHERE` from a data value.
  - **`@memberjunction/generic-database-provider`, `@memberjunction/postgresql-dataprovider`** — end-user search terms substituted into `UserSearchParamFormatAPI` predicates, plus view-template inner SQL and PG identifier quoting. Also `QueryCompositionEngine.renameSQLIdentifier`, which rewrites CTE identifiers in composed queries: the search side was regex-escaped but the replacement side was not, so a `$` in a deconflicted CTE name (SQL Server bracketed and PG quoted identifiers both permit one) was expanded into the executed SQL.
  - **`@memberjunction/ai-prompts`, `@memberjunction/computer-use`, `@memberjunction/ai-vector-sync`, `@memberjunction/aiengine`, `@memberjunction/ai-agents`** — assistant prefill text (routinely contains `$$` for LaTeX or currency), computer-use goals/URLs/step summaries, embedding-document field values, and entity field values, all interpolated into prompts and templates.
  - **`@memberjunction/metadata-sync`** — parameter values in the debug SQL log.
  - **`@memberjunction/testing-engine`** — test input/expected/actual values into the LLM-judge prompt, and parameter values into `SQLValidatorOracle`'s generated SQL.
  - **`@memberjunction/sql-converter`** — the configured schema name substituted into emitted PostgreSQL view SQL, in both `ViewRule` and its previously-missed twin in `InsertRule`. The schema is now escaped on the _search_ side too: a `$` in it acted as an end-anchor, so the pattern matched nothing and the conversion silently emitted no rewrite.
  - **`@memberjunction/sql-parser`** — `restoreAliases` swaps generated aliases back to the caller's original bracketed identifiers. Two of its three branches used `split`/`join` and were already safe; the third expanded `$`-sequences, so `[a$'b]` spliced surrounding SQL into an identifier. The aliasing path fires precisely _because_ an identifier contains a non-word character, so the input that triggers aliasing is the input that corrupted the restore. Reached from the public `ToSQL()`.
  - **`@memberjunction/sqlserver-dataprovider`** — batch execution rewrites `@name` placeholders to `@q<N>_name`; the parameter name went into the `RegExp` unescaped, so a `$` in it prevented the rewrite entirely and mssql failed with "Must declare the scalar variable". Sibling of the PostgreSQL `escapeRegExp` fix below.
  - **`@memberjunction/react-linter`** — component data substituted into diagnostic messages.
  - **`@memberjunction/actions-bizapps-social`, `@memberjunction/ai-cli`** — hardened a numeric-only site; documented the AICLI JSON highlighter's `$1` back-references as intentional.

  Also fixes a **test-tooling safety defect** found while verifying the above on a clean database: `@memberjunction/testing-cli` loaded `.env` with `dotenv.config({ override: true })`, so a variable already set in the environment was overwritten. `DB_DATABASE=MJ_scratch mj test …` was silently discarded and the suite ran — **including mutation tests** — against whatever `.env` pointed at. That made the "one database per agent" rule unenforceable by environment variable and diverged from every other `mj` command (`migrate`, `codegen`, `sync push` all honour the environment). `override` is now dotenv's default `false`, so `.env` still fills in anything unset but an explicit value wins. Guarded by a unit test. **Note the inverse hazard when upgrading:** any environment that exports `DB_*` globally — a Docker image, a CI container, a stale `export` in a shell profile — now wins over `.env`, where `.env` used to be authoritative. If a `mj test` run suddenly targets an unexpected database, check the exported environment first; the CLI prints `config.dbDatabase: <name>` at startup.

  And an adjacent defect found while testing the above: `PostgreSQLDataProvider.quoteFieldNamesInToken` interpolated a field name into a `RegExp` **without escaping regex metacharacters**, so a column named `a.b` matched (and wrongly quoted) unrelated text like `axb`, and a column containing `$` was never matched at all — which had also made the replacement-side fix on that line unreachable. Field names are now escaped before interpolation.

  Also adds `.github/scripts/check-dynamic-replace.mjs`, a CI gate that flags `.replace()`/`.replaceAll()` whose replacement is neither a string literal nor a function. No existing lint rule covered this — the React `string-replace-all-occurrences` rule only ever inspects the _search_ argument. The gate is line-aware (only lines a change touches), since ~100 pre-existing sites remain and a bare identifier holding a function reference is indistinguishable from one holding a string; `--all` is available for auditing. Regression tests now push `$$`, `$&`, `` $` ``, `$'` and `$1` through each fixed path.

  Also fixes a **silently inert security check** found while verifying the above. `BaseTestDriver.Provider` fell back to `new Metadata() as unknown as IMetadataProvider`. `Metadata` is a facade that proxies a hand-maintained subset of members to the global provider, not a provider itself, and the cast is the only reason the compiler accepted it. Members it does not proxy read `undefined` — `RowLevelSecurityFilters` among them. The integration suite's `discoverTokenFilter` reads exactly that property to find a `{{UserID}}`-scoped filter, so it always found none: the `rls-isolation` RLS1/RLS2 token-substitution checks skipped-as-pass **on every database**, while the bundle reported green. There were 13 filters present, 5 of them `{{UserID}}`-scoped. The fallback now returns the global provider, which is what the getter's own doc comment always promised, and both checks now execute. A new `rls-isolation` check (RLS11) additionally pushes `$$`, `$&`, `` $` ``, `$'` and `$1` through a substituted user property and executes the resulting predicate, so the RLS half of this fix has live coverage rather than unit coverage alone.

- 41b0d28: Load Open App server packages in every MJ process, not only MJAPI (#4199).

  `mj sync push` (and `mj app …`, `mj test`, the MCP/A2A servers, the integration-test bootstrap)
  never imported an installed app's server package, so `Metadata.GetEntityObject` handed back a
  generic `BaseEntity` for the app's entities and every custom `Save()`, validation rule and
  lifecycle hook was silently skipped — while MJ core's own server subclasses, loaded through the
  lite manifest, did run. New `@memberjunction/dynamic-packages` extracts the loader (and the
  host-anchored import) out of `server-bootstrap` into a package with no MJ runtime dependencies,
  and each host is now one `LoadDynamicPackages({ processId })` call. ServerBootstrap consumes it
  with two deliberate behaviour changes: it no longer attempts to import the Angular forms package
  into Node, and when an `mj-app.json` sits beside its `mj.config.cjs` (an Open App repo running its
  own dev host) it now loads that app's server packages and resolver paths too.

  `dynamicPackages.server[]` stays the single list `mj app install` writes; when both it and an
  `mj-app.json` name a package, the config entry decides `Enabled` and scoping while the manifest's
  on-disk location remains the resolution fallback. Entries gain optional
  `Processes` / `ExcludeProcesses` (process IDs or prefixes: `cli`, `cli:sync`, `cli:sync:push`,
  `mjapi`, `mcp`, …) and the section gains an optional `policy` map, so a package can be scoped to
  just `mj sync` or switched off for `mj migrate`. `MJ_DYNAMIC_PACKAGES=none` and the global CLI
  flag `--no-app-packages` (declared in `--help`) disable loading for one run — for app packages AND the
  host's own generated packages; MJ core's classes still load from the manifest. The `mj` prerun hook
  publishes its process id through `MJ_DYNAMIC_PACKAGES_PROCESS` so the nested `ai-cli` /
  `testing-cli` bootstraps apply the same scoping and policy. A package already loaded in the process
  is handed back from cache without re-running its startup export. New guide:
  `guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md`. `mj sync push` now warns, once per entity,
  when it is about to write with a `BaseEntity` because no subclass is registered.

- fd0a019: Follow-ups to the dynamic-package loader (#4199) from testing it end to end:
  - The `mj` CLI's config schema no longer requires `AppName` on hand-authored `dynamicPackages.server[]` entries and accepts every `policy` value the loader accepts, so the README's own examples no longer make `mj migrate` / `mj clean` / `mj app check-updates` abort with a misleading "Database credentials are missing" error.
  - A workspace member found on disk via `mj-app.json` but not yet built is reported as not-found (with the missing entry file named) instead of as a load failure that warned on every command.
  - The standalone `mj-ai` / `mj-testing` provider bootstraps log through a new `StderrDynamicPackagesLogger`, so `--format=json` / `--output=json` stdout is no longer prefixed with loader progress lines.
  - README: scoping examples use `cli:codegen` instead of `cli:migrate` (migrate is a light command that never loads app packages), and mode `none` is documented as skipping the host's generated packages too.

- 8d0d45a: build: declare dependencies that npm's hoisting was silently supplying, as part of the monorepo's cutover to pnpm.

  Under npm, a package could import a module it never declared and still resolve it, because npm flattens everything into the workspace-root `node_modules`. pnpm's strict, isolated linking gives a package only what it declares — so each of these was a latent bug that happened to work. They are fixed here independently of the package manager; nothing about the published API changes.

  Added declarations: `@types/mssql` (codegen-lib, sqlserver-dataprovider, testing-cli, testing-integration, react-test-harness), `@types/pg` (codegen-lib), `@types/express` (messaging-adapters, server-extensions-core), `@types/fs-extra` (codegen-lib), `@types/babel__traverse` (react-linter), `ora` (ai-cli), `glob` (react-test-harness), `tslib` (ng-bootstrap, which compiles with `importHelpers`), `@auth0/auth0-spa-js` (ng-auth-services), `@memberjunction/core-entities` + `@memberjunction/global` + `@memberjunction/aiengine` (cli), and `@memberjunction/ng-react` (ng-explorer-core, reached from a generated file).

  Two changes are more than a declaration:
  - **`@memberjunction/server`**: `@types/express` moves `^4.17.25` → `^5.0.6`. The package declares `express@^5.2.1` at runtime, so it was only compiling because hoisting supplied the v5 types that six sibling packages declare. The types now match the express it actually runs.
  - **`@memberjunction/ng-auth-services`**: `angularProviderFactory` gains an explicit `Provider[]` return type. Declaring `@auth0/auth0-spa-js` alone does not resolve TS2742 — the emitted declaration file still needed a nameable type rather than one inferred through a transitive package path.

  (A third change in this set applied to `@memberjunction/scheduled-actions-server` — dropping `@types/axios`, a deprecated stub carrying no type definitions. That package has since been removed from the workspace, so its entry is no longer part of this changeset.)

- d8adda1: **BREAKING — `UserCache` moved packages. Update the import, not just the call.**

  `UserCache` now lives in `@memberjunction/generic-database-provider`. It is no longer exported
  from `@memberjunction/sqlserver-dataprovider`, and there is deliberately **no re-export shim**,
  so every import of the symbol must be repointed or it will fail to resolve:

  ```diff
  - import { UserCache } from '@memberjunction/sqlserver-dataprovider';
  + import { UserCache } from '@memberjunction/generic-database-provider';
  ```

  `Refresh` is now dialect-neutral and takes the configured provider rather than an
  `mssql.ConnectionPool`:

  ```diff
  - await UserCache.Instance.Refresh(pool, intervalMs);
  + await UserCache.Instance.Refresh(provider, intervalMs);
  ```

  **These are two separate breaks, and the first is much wider than the second.** The import path
  affects _every_ consumer of the symbol — reads included. The signature affects only the handful
  of callers of `Refresh`. Anything that imports `UserCache` merely to call `Users`,
  `GetSystemUser()` or `UserByName()` still has to change its import, so a consumer who reads only
  "the signature changed" will treat this as a no-op and fail to build. In this repo the split was
  56 files versus 9 call sites.

  Packages that import `UserCache` must also declare `@memberjunction/generic-database-provider`
  as a dependency — pnpm resolves strictly, so an undeclared import fails rather than falling
  through to a hoisted copy.

  **Check for dynamic imports too**, not just static ones. `await import('@memberjunction/sqlserver-dataprovider')`
  destructuring `UserCache` breaks the same way, and a grep for `import { … } from` will not find it.

  **Unchanged:** the read surface (`Users`, `GetSystemUser`, `UserByName`, `SYSTEM_USER_ID`), and
  the class name. The name is load-bearing — `BaseSingleton` keys its global store on the
  constructor name, so keeping it `UserCache` preserves singleton identity across the move.

  **Also fixed:** `_users` now initializes to `[]`. It previously stayed `undefined` after a
  `Refresh` that never ran or that failed (failures are swallowed into `LogError`), so
  `GetSystemUser()` threw a `TypeError` off `.find()` instead of returning `undefined` as its
  callers already assume.

  **Why:** the cache was dialect-neutral except for that one `mssql` type, which left PostgreSQL
  with no user cache at all and produced four separate hand-rolled "read `vwUsers` + `vwUserRoles`,
  build `UserInfo[]`" implementations — one of which reached into the singleton's private field
  through a cast from another package. Those are all removed, and a PostgreSQL process that never
  goes through the server bootstrap now has a system user.

- Updated dependencies [394d276]
- Updated dependencies [634aa8c]
- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [afd6fd6]
- Updated dependencies [c42c0e8]
- Updated dependencies [79483bf]
- Updated dependencies [2a14c26]
- Updated dependencies [22ec804]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [d4a5b4c]
- Updated dependencies [67e4c9e]
- Updated dependencies [8206993]
- Updated dependencies [f5ec13b]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [e63ac04]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [199eb2b]
- Updated dependencies [1940a4d]
- Updated dependencies [489aecd]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
- Updated dependencies [41b0d28]
- Updated dependencies [fd0a019]
- Updated dependencies [e2ad3c0]
- Updated dependencies [5ecfdb4]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [ada8784]
- Updated dependencies [8ec1515]
- Updated dependencies [eb962a1]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [11de1a3]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [8c9ed6f]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [516f4fb]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [6cbed1d]
- Updated dependencies [be0bdb2]
- Updated dependencies [a723521]
- Updated dependencies [5f33ca8]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [394d276]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [7857d8e]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [23c2521]
- Updated dependencies [3b6be0b]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [0acf96e]
- Updated dependencies [8d0d45a]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [9cbe17f]
- Updated dependencies [80fcb61]
- Updated dependencies [9fc0e2d]
- Updated dependencies [97cbf5f]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [9a29da4]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [512bb53]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [c11f8c6]
- Updated dependencies [88d751d]
- Updated dependencies [1748491]
- Updated dependencies [1100077]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [0db6105]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [cda0187]
- Updated dependencies [f2f1491]
- Updated dependencies [faac5b5]
- Updated dependencies [a1a8989]
- Updated dependencies [29c3dc8]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [ca3657d]
- Updated dependencies [394d276]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [d8adda1]
- Updated dependencies [d0eab88]
- Updated dependencies [88f8898]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [394d276]
- Updated dependencies [1c0d586]
  - @memberjunction/actions@6.1.0
  - @memberjunction/ai-core-plus@6.1.0
  - @memberjunction/ai-agents@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/ai@6.1.0
  - @memberjunction/sqlserver-dataprovider@6.1.0
  - @memberjunction/generic-database-provider@6.1.0
  - @memberjunction/ai-cerebras@6.1.0
  - @memberjunction/core-entities-server@6.1.0
  - @memberjunction/ai-groq@6.1.0
  - @memberjunction/ai-mistral@6.1.0
  - @memberjunction/ai-openai@6.1.0
  - @memberjunction/core-actions@6.1.0
  - @memberjunction/ai-prompts@6.1.0
  - @memberjunction/dynamic-packages@6.1.0
  - @memberjunction/ai-anthropic@6.1.0
  - @memberjunction/ai-betty-bot@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [44fca09]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [88f8898]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/ai-agents@6.1.0-edge.7
  - @memberjunction/ai@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/generic-database-provider@6.1.0-edge.7
  - @memberjunction/core-entities-server@6.1.0-edge.7
  - @memberjunction/ai-anthropic@6.1.0-edge.7
  - @memberjunction/ai-openai@6.1.0-edge.7
  - @memberjunction/ai-cerebras@6.1.0-edge.7
  - @memberjunction/ai-groq@6.1.0-edge.7
  - @memberjunction/ai-prompts@6.1.0-edge.7
  - @memberjunction/ai-core-plus@6.1.0-edge.7
  - @memberjunction/core-actions@6.1.0-edge.7
  - @memberjunction/actions@6.1.0-edge.7
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.7
  - @memberjunction/ai-betty-bot@6.1.0-edge.7
  - @memberjunction/ai-mistral@6.1.0-edge.7
  - @memberjunction/dynamic-packages@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- 41b0d28: Load Open App server packages in every MJ process, not only MJAPI (#4199).

  `mj sync push` (and `mj app …`, `mj test`, the MCP/A2A servers, the integration-test bootstrap)
  never imported an installed app's server package, so `Metadata.GetEntityObject` handed back a
  generic `BaseEntity` for the app's entities and every custom `Save()`, validation rule and
  lifecycle hook was silently skipped — while MJ core's own server subclasses, loaded through the
  lite manifest, did run. New `@memberjunction/dynamic-packages` extracts the loader (and the
  host-anchored import) out of `server-bootstrap` into a package with no MJ runtime dependencies,
  and each host is now one `LoadDynamicPackages({ processId })` call. ServerBootstrap consumes it
  with two deliberate behaviour changes: it no longer attempts to import the Angular forms package
  into Node, and when an `mj-app.json` sits beside its `mj.config.cjs` (an Open App repo running its
  own dev host) it now loads that app's server packages and resolver paths too.

  `dynamicPackages.server[]` stays the single list `mj app install` writes; when both it and an
  `mj-app.json` name a package, the config entry decides `Enabled` and scoping while the manifest's
  on-disk location remains the resolution fallback. Entries gain optional
  `Processes` / `ExcludeProcesses` (process IDs or prefixes: `cli`, `cli:sync`, `cli:sync:push`,
  `mjapi`, `mcp`, …) and the section gains an optional `policy` map, so a package can be scoped to
  just `mj sync` or switched off for `mj migrate`. `MJ_DYNAMIC_PACKAGES=none` and the global CLI
  flag `--no-app-packages` (declared in `--help`) disable loading for one run — for app packages AND the
  host's own generated packages; MJ core's classes still load from the manifest. The `mj` prerun hook
  publishes its process id through `MJ_DYNAMIC_PACKAGES_PROCESS` so the nested `ai-cli` /
  `testing-cli` bootstraps apply the same scoping and policy. A package already loaded in the process
  is handed back from cache without re-running its startup export. New guide:
  `guides/DYNAMIC_PACKAGE_LOADING_GUIDE.md`. `mj sync push` now warns, once per entity,
  when it is about to write with a `BaseEntity` because no subclass is registered.

- fd0a019: Follow-ups to the dynamic-package loader (#4199) from testing it end to end:
  - The `mj` CLI's config schema no longer requires `AppName` on hand-authored `dynamicPackages.server[]` entries and accepts every `policy` value the loader accepts, so the README's own examples no longer make `mj migrate` / `mj clean` / `mj app check-updates` abort with a misleading "Database credentials are missing" error.
  - A workspace member found on disk via `mj-app.json` but not yet built is reported as not-found (with the missing entry file named) instead of as a load failure that warned on every command.
  - The standalone `mj-ai` / `mj-testing` provider bootstraps log through a new `StderrDynamicPackagesLogger`, so `--format=json` / `--output=json` stdout is no longer prefixed with loader progress lines.
  - README: scoping examples use `cli:codegen` instead of `cli:migrate` (migrate is a light command that never loads app packages), and mode `none` is documented as skipping the host's generated packages too.

- Updated dependencies [634aa8c]
- Updated dependencies [2c826f7]
- Updated dependencies [b7819d2]
- Updated dependencies [2a14c26]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [67e4c9e]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [489aecd]
- Updated dependencies [41b0d28]
- Updated dependencies [fd0a019]
- Updated dependencies [43f9133]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [eb962a1]
- Updated dependencies [8d880cc]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [a723521]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [80fcb61]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [512bb53]
- Updated dependencies [c11f8c6]
- Updated dependencies [1748491]
- Updated dependencies [0db6105]
- Updated dependencies [7fefca2]
- Updated dependencies [cda0187]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [d0eab88]
  - @memberjunction/ai-core-plus@6.1.0-edge.6
  - @memberjunction/ai-agents@6.1.0-edge.6
  - @memberjunction/ai@6.1.0-edge.6
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/ai-cerebras@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/actions@6.1.0-edge.6
  - @memberjunction/generic-database-provider@6.1.0-edge.6
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.6
  - @memberjunction/dynamic-packages@6.1.0-edge.6
  - @memberjunction/core-actions@6.1.0-edge.6
  - @memberjunction/core-entities-server@6.1.0-edge.6
  - @memberjunction/ai-prompts@6.1.0-edge.6
  - @memberjunction/ai-anthropic@6.1.0-edge.6
  - @memberjunction/ai-betty-bot@6.1.0-edge.6
  - @memberjunction/ai-groq@6.1.0-edge.6
  - @memberjunction/ai-mistral@6.1.0-edge.6
  - @memberjunction/ai-openai@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- cffd286: Fix five gaps in the agent-first CLI work, found in review.

  **`-f` works again on `mj test *`.** Widening `--format` to the canonical vocabulary had
  swapped in a flag with no short form, so `mj test run -f json` — and the same on `list`,
  `history`, `compare`, `validate`, `suite`, and `regression compare` — started failing with
  "Nonexistent flag". Widening the accepted _values_ must not narrow the accepted
  _spellings_; `-f` is restored on all seven. The `mj ai` family deliberately keeps no `-f`:
  `--format` is new there, and `mj ai audit agent-run` already spends `-f` on `--file`.

  **`mj ai agents run --chat` no longer hangs when spawned.** It went straight into an stdin
  REPL without passing through the interactivity guard. It now refuses up front — before
  loading the AI services — and points at `--prompt`, which does work headlessly.

  **`mj install` fails before it writes anything.** The guard lived in the prompt handler, so
  a non-interactive install got as far as scaffolding files and only then hit the version
  picker it could not answer. A preflight check now refuses at the start, leaving the target
  directory untouched. Relatedly, the CLI no longer registers its interactive prompt bridge
  under `--yes`: it was racing the engine's own auto-resolver safety net and could turn a
  working headless install into an exit(1).

  **Machine output stays machine-readable.** `mj ai actions run --dry-run` printed coloured
  prose regardless of `--format`, and an empty `mj ai agents list` / `actions list` returned
  the sentence "No agents found." even under `--format=json`, which no JSON parser accepts.
  The dry run now renders through the resolved formatter, and an empty list is `[]` in json
  mode while keeping the readable sentence for humans.

  **`mj sync file-reset` validates before it connects.** It opened a database connection and
  loaded the sync engine before checking whether `--sections` or `--all` was supplied, so a
  run missing them paid for a full connection just to be told which flag to pass. All input
  resolution now happens first.

- 574008d: Make the `mj` CLI agent-first, following the model the ElevenLabs CLI adopted.

  **Prompting now follows the terminal.** A command prompts when stdin and stdout are both
  TTYs — so nothing changes for a human — and does not when either is piped, when a CI
  environment variable is set, or when `TERM=dumb`. In those cases a command that needs a
  value it wasn't given fails immediately naming the flag that supplies it, instead of
  blocking on stdin forever. Previously `mj sync init` had four prompts and no escape flags
  at all, and `mj install --legacy` had two dozen; both hung an agent indefinitely. Override
  the detection with the global `--interactive` / `--no-interactive`, or pin it for a session
  with `MJ_CLI_INTERACTIVE`.

  **Output follows the pipe.** With no explicit `--format`, a non-TTY stdout resolves to
  `json` and all decorative chrome (banner, spinners, color) is suppressed — no flag
  required. `MJ_CLI_FORMAT` pins the format for a shell session.

  **One `--format` spelling CLI-wide.** `mj test *` (`console|json|markdown`) and `mj ai *`
  (`compact|json|table`) now also accept the canonical `--format text|json|md`. Every
  existing value keeps working, and an explicit legacy value still wins over inference.

  **`mj usage` covers the whole CLI.** The tier-1 domain map went from 3 domains to 23, and
  every domain now has a `mj <domain> usage` page. Entries for commands that aren't
  `BaseCLIPlugin` plugins are derived from oclif's own manifest at runtime, so they cannot
  drift; only the per-domain runtime budget is hand-maintained.

  **Richer result envelope.** `MJCLIResult` now carries a `version` field (stamped on every
  serialized result) and `MJCLIResultError` gains machine-readable `code` and actionable
  `suggestion` fields. JSON output is compact when piped and pretty on a terminal.

  Behavioral change: a command that used to prompt when spawned or piped now fails with an
  actionable error instead of hanging. Interactive use at a terminal is unchanged.
  `mj sync init` gains `--setup-entity`, `--entity`, `--dir`, and `--overwrite` to make it
  fully scriptable.

- Updated dependencies [b1b24d7]
- Updated dependencies [afd6fd6]
- Updated dependencies [c42c0e8]
- Updated dependencies [79483bf]
- Updated dependencies [22ec804]
- Updated dependencies [8206993]
- Updated dependencies [1a2ce13]
- Updated dependencies [e63ac04]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [ada8784]
- Updated dependencies [d66a26a]
- Updated dependencies [5f33ca8]
- Updated dependencies [23c2521]
- Updated dependencies [9cbe17f]
- Updated dependencies [5fc861f]
- Updated dependencies [88d751d]
- Updated dependencies [d7feeae]
- Updated dependencies [29c3dc8]
- Updated dependencies [905820a]
  - @memberjunction/ai@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/ai-agents@6.1.0-edge.5
  - @memberjunction/ai-core-plus@6.1.0-edge.5
  - @memberjunction/core-entities-server@6.1.0-edge.5
  - @memberjunction/ai-groq@6.1.0-edge.5
  - @memberjunction/ai-openai@6.1.0-edge.5
  - @memberjunction/core-actions@6.1.0-edge.5
  - @memberjunction/ai-prompts@6.1.0-edge.5
  - @memberjunction/generic-database-provider@6.1.0-edge.5
  - @memberjunction/ai-anthropic@6.1.0-edge.5
  - @memberjunction/ai-betty-bot@6.1.0-edge.5
  - @memberjunction/ai-cerebras@6.1.0-edge.5
  - @memberjunction/ai-mistral@6.1.0-edge.5
  - @memberjunction/actions@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [e2ad3c0]
- Updated dependencies [de6eb14]
- Updated dependencies [a2c528f]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [516f4fb]
- Updated dependencies [647bd71]
- Updated dependencies [6cbed1d]
- Updated dependencies [7857d8e]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0db4f4f]
- Updated dependencies [faac5b5]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/ai@6.1.0-edge.4
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/core-actions@6.1.0-edge.4
  - @memberjunction/core-entities-server@6.1.0-edge.4
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.4
  - @memberjunction/ai-betty-bot@6.1.0-edge.4
  - @memberjunction/ai-agents@6.1.0-edge.4
  - @memberjunction/ai-core-plus@6.1.0-edge.4
  - @memberjunction/ai-prompts@6.1.0-edge.4
  - @memberjunction/ai-anthropic@6.1.0-edge.4
  - @memberjunction/ai-cerebras@6.1.0-edge.4
  - @memberjunction/ai-groq@6.1.0-edge.4
  - @memberjunction/ai-mistral@6.1.0-edge.4
  - @memberjunction/ai-openai@6.1.0-edge.4
  - @memberjunction/actions@6.1.0-edge.4
  - @memberjunction/generic-database-provider@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- 07cb22e: Fix `$`-sequence corruption in `String.prototype.replace` calls carrying runtime data (#3171).

  `replace(search, replacement)` treats `$$`, `$&`, `` $` ``, `$'` and `$1`–`$99` as metacharacters when `replacement` is a **string**. Every site below passed runtime data there, so a `$` in that data was silently executed rather than inserted. The `$&`/`` $` ``/`$'` forms are worse than value corruption: they splice surrounding text _into_ the value. All are fixed by passing a replacement **function**, whose return value is used literally.
  - **`@memberjunction/installer` — corrupted secrets (highest impact).** Re-running `mj install` syncs the root `.env` into MJAPI's. A DB password containing `$&` had the _stale_ MJAPI password spliced into it; ``$` `` spliced in the preceding `.env` line. The result was a wrong secret written to disk with no error, surfacing later as "MJAPI can't connect". Only the replace branch was affected — fresh installs (append branch, string concatenation) were always correct, which is why this survived. Also fixes the `newUserSetup` block (embeds user name/email) and the `mjRepoVersion` and Explorer `environment.ts` patchers.
  - **`@memberjunction/core` — rewritten RLS predicates.** `RowLevelSecurityFilterInfo.MarkupFilterText` substitutes user properties, magic-link scope and `{{Acting*}}` tokens into row-level-security filters. A `$` in any of them rewrote the predicate — the exact outcome the neighbouring `'`-escaping exists to prevent. This feeds `GetEffectiveRowFilterWhereClause`, used across RunView reads, Create and Update. Also fixes organic-key `Custom` normalization, which builds a SQL `WHERE` from a data value.
  - **`@memberjunction/generic-database-provider`, `@memberjunction/postgresql-dataprovider`** — end-user search terms substituted into `UserSearchParamFormatAPI` predicates, plus view-template inner SQL and PG identifier quoting. Also `QueryCompositionEngine.renameSQLIdentifier`, which rewrites CTE identifiers in composed queries: the search side was regex-escaped but the replacement side was not, so a `$` in a deconflicted CTE name (SQL Server bracketed and PG quoted identifiers both permit one) was expanded into the executed SQL.
  - **`@memberjunction/ai-prompts`, `@memberjunction/computer-use`, `@memberjunction/ai-vector-sync`, `@memberjunction/aiengine`, `@memberjunction/ai-agents`** — assistant prefill text (routinely contains `$$` for LaTeX or currency), computer-use goals/URLs/step summaries, embedding-document field values, and entity field values, all interpolated into prompts and templates.
  - **`@memberjunction/metadata-sync`** — parameter values in the debug SQL log.
  - **`@memberjunction/testing-engine`** — test input/expected/actual values into the LLM-judge prompt, and parameter values into `SQLValidatorOracle`'s generated SQL.
  - **`@memberjunction/sql-converter`** — the configured schema name substituted into emitted PostgreSQL view SQL, in both `ViewRule` and its previously-missed twin in `InsertRule`. The schema is now escaped on the _search_ side too: a `$` in it acted as an end-anchor, so the pattern matched nothing and the conversion silently emitted no rewrite.
  - **`@memberjunction/sql-parser`** — `restoreAliases` swaps generated aliases back to the caller's original bracketed identifiers. Two of its three branches used `split`/`join` and were already safe; the third expanded `$`-sequences, so `[a$'b]` spliced surrounding SQL into an identifier. The aliasing path fires precisely _because_ an identifier contains a non-word character, so the input that triggers aliasing is the input that corrupted the restore. Reached from the public `ToSQL()`.
  - **`@memberjunction/sqlserver-dataprovider`** — batch execution rewrites `@name` placeholders to `@q<N>_name`; the parameter name went into the `RegExp` unescaped, so a `$` in it prevented the rewrite entirely and mssql failed with "Must declare the scalar variable". Sibling of the PostgreSQL `escapeRegExp` fix below.
  - **`@memberjunction/react-linter`** — component data substituted into diagnostic messages.
  - **`@memberjunction/actions-bizapps-social`, `@memberjunction/ai-cli`** — hardened a numeric-only site; documented the AICLI JSON highlighter's `$1` back-references as intentional.

  Also fixes a **test-tooling safety defect** found while verifying the above on a clean database: `@memberjunction/testing-cli` loaded `.env` with `dotenv.config({ override: true })`, so a variable already set in the environment was overwritten. `DB_DATABASE=MJ_scratch mj test …` was silently discarded and the suite ran — **including mutation tests** — against whatever `.env` pointed at. That made the "one database per agent" rule unenforceable by environment variable and diverged from every other `mj` command (`migrate`, `codegen`, `sync push` all honour the environment). `override` is now dotenv's default `false`, so `.env` still fills in anything unset but an explicit value wins. Guarded by a unit test. **Note the inverse hazard when upgrading:** any environment that exports `DB_*` globally — a Docker image, a CI container, a stale `export` in a shell profile — now wins over `.env`, where `.env` used to be authoritative. If a `mj test` run suddenly targets an unexpected database, check the exported environment first; the CLI prints `config.dbDatabase: <name>` at startup.

  And an adjacent defect found while testing the above: `PostgreSQLDataProvider.quoteFieldNamesInToken` interpolated a field name into a `RegExp` **without escaping regex metacharacters**, so a column named `a.b` matched (and wrongly quoted) unrelated text like `axb`, and a column containing `$` was never matched at all — which had also made the replacement-side fix on that line unreachable. Field names are now escaped before interpolation.

  Also adds `.github/scripts/check-dynamic-replace.mjs`, a CI gate that flags `.replace()`/`.replaceAll()` whose replacement is neither a string literal nor a function. No existing lint rule covered this — the React `string-replace-all-occurrences` rule only ever inspects the _search_ argument. The gate is line-aware (only lines a change touches), since ~100 pre-existing sites remain and a bare identifier holding a function reference is indistinguishable from one holding a string; `--all` is available for auditing. Regression tests now push `$$`, `$&`, `` $` ``, `$'` and `$1` through each fixed path.

  Also fixes a **silently inert security check** found while verifying the above. `BaseTestDriver.Provider` fell back to `new Metadata() as unknown as IMetadataProvider`. `Metadata` is a facade that proxies a hand-maintained subset of members to the global provider, not a provider itself, and the cast is the only reason the compiler accepted it. Members it does not proxy read `undefined` — `RowLevelSecurityFilters` among them. The integration suite's `discoverTokenFilter` reads exactly that property to find a `{{UserID}}`-scoped filter, so it always found none: the `rls-isolation` RLS1/RLS2 token-substitution checks skipped-as-pass **on every database**, while the bundle reported green. There were 13 filters present, 5 of them `{{UserID}}`-scoped. The fallback now returns the global provider, which is what the getter's own doc comment always promised, and both checks now execute. A new `rls-isolation` check (RLS11) additionally pushes `$$`, `$&`, `` $` ``, `$'` and `$1` through a substituted user property and executes the resulting predicate, so the RLS half of this fix has live coverage rather than unit coverage alone.

- Updated dependencies [834f8d7]
- Updated dependencies [d4a5b4c]
- Updated dependencies [f5ec13b]
- Updated dependencies [199eb2b]
- Updated dependencies [e7f1f88]
- Updated dependencies [07cb22e]
- Updated dependencies [711c208]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [06ccfb2]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [8ec1515]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [d907a1b]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [cefc302]
- Updated dependencies [8c9ed6f]
- Updated dependencies [9cd81ca]
- Updated dependencies [2875f6f]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [3b6be0b]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [9f6a53b]
- Updated dependencies [6d7d3da]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ai-agents@6.1.0-edge.3
  - @memberjunction/core-entities-server@6.1.0-edge.3
  - @memberjunction/ai@6.1.0-edge.3
  - @memberjunction/ai-cerebras@6.1.0-edge.3
  - @memberjunction/ai-groq@6.1.0-edge.3
  - @memberjunction/ai-mistral@6.1.0-edge.3
  - @memberjunction/ai-core-plus@6.1.0-edge.3
  - @memberjunction/generic-database-provider@6.1.0-edge.3
  - @memberjunction/ai-prompts@6.1.0-edge.3
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.3
  - @memberjunction/core-actions@6.1.0-edge.3
  - @memberjunction/ai-anthropic@6.1.0-edge.3
  - @memberjunction/ai-betty-bot@6.1.0-edge.3
  - @memberjunction/ai-openai@6.1.0-edge.3
  - @memberjunction/actions@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- d8adda1: **BREAKING — `UserCache` moved packages. Update the import, not just the call.**

  `UserCache` now lives in `@memberjunction/generic-database-provider`. It is no longer exported
  from `@memberjunction/sqlserver-dataprovider`, and there is deliberately **no re-export shim**,
  so every import of the symbol must be repointed or it will fail to resolve:

  ```diff
  - import { UserCache } from '@memberjunction/sqlserver-dataprovider';
  + import { UserCache } from '@memberjunction/generic-database-provider';
  ```

  `Refresh` is now dialect-neutral and takes the configured provider rather than an
  `mssql.ConnectionPool`:

  ```diff
  - await UserCache.Instance.Refresh(pool, intervalMs);
  + await UserCache.Instance.Refresh(provider, intervalMs);
  ```

  **These are two separate breaks, and the first is much wider than the second.** The import path
  affects _every_ consumer of the symbol — reads included. The signature affects only the handful
  of callers of `Refresh`. Anything that imports `UserCache` merely to call `Users`,
  `GetSystemUser()` or `UserByName()` still has to change its import, so a consumer who reads only
  "the signature changed" will treat this as a no-op and fail to build. In this repo the split was
  56 files versus 9 call sites.

  Packages that import `UserCache` must also declare `@memberjunction/generic-database-provider`
  as a dependency — pnpm resolves strictly, so an undeclared import fails rather than falling
  through to a hoisted copy.

  **Check for dynamic imports too**, not just static ones. `await import('@memberjunction/sqlserver-dataprovider')`
  destructuring `UserCache` breaks the same way, and a grep for `import { … } from` will not find it.

  **Unchanged:** the read surface (`Users`, `GetSystemUser`, `UserByName`, `SYSTEM_USER_ID`), and
  the class name. The name is load-bearing — `BaseSingleton` keys its global store on the
  constructor name, so keeping it `UserCache` preserves singleton identity across the move.

  **Also fixed:** `_users` now initializes to `[]`. It previously stayed `undefined` after a
  `Refresh` that never ran or that failed (failures are swallowed into `LogError`), so
  `GetSystemUser()` threw a `TypeError` off `.find()` instead of returning `undefined` as its
  callers already assume.

  **Why:** the cache was dialect-neutral except for that one `mssql` type, which left PostgreSQL
  with no user cache at all and produced four separate hand-rolled "read `vwUsers` + `vwUserRoles`,
  build `UserInfo[]`" implementations — one of which reached into the singleton's private field
  through a cast from another package. Those are all removed, and a PostgreSQL process that never
  goes through the server bootstrap now has a system user.

- Updated dependencies [255d506]
- Updated dependencies [5ecfdb4]
- Updated dependencies [59def38]
- Updated dependencies [11de1a3]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [9fc0e2d]
- Updated dependencies [97cbf5f]
- Updated dependencies [fccd0b2]
- Updated dependencies [9a29da4]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [d8adda1]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/ai@6.1.0-edge.2
  - @memberjunction/ai-openai@6.1.0-edge.2
  - @memberjunction/ai-agents@6.1.0-edge.2
  - @memberjunction/actions@6.1.0-edge.2
  - @memberjunction/generic-database-provider@6.1.0-edge.2
  - @memberjunction/core-entities-server@6.1.0-edge.2
  - @memberjunction/ai-core-plus@6.1.0-edge.2
  - @memberjunction/ai-groq@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.2
  - @memberjunction/core-actions@6.1.0-edge.2
  - @memberjunction/ai-prompts@6.1.0-edge.2
  - @memberjunction/ai-anthropic@6.1.0-edge.2
  - @memberjunction/ai-betty-bot@6.1.0-edge.2
  - @memberjunction/ai-cerebras@6.1.0-edge.2
  - @memberjunction/ai-mistral@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/actions@6.1.0-edge.1
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ai-agents@6.1.0-edge.1
  - @memberjunction/ai-mistral@6.1.0-edge.1
  - @memberjunction/ai-core-plus@6.1.0-edge.1
  - @memberjunction/core-actions@6.1.0-edge.1
  - @memberjunction/ai-prompts@6.1.0-edge.1
  - @memberjunction/core-entities-server@6.1.0-edge.1
  - @memberjunction/ai@6.1.0-edge.1
  - @memberjunction/ai-anthropic@6.1.0-edge.1
  - @memberjunction/ai-betty-bot@6.1.0-edge.1
  - @memberjunction/ai-cerebras@6.1.0-edge.1
  - @memberjunction/ai-groq@6.1.0-edge.1
  - @memberjunction/ai-openai@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- 8d0d45a: build: declare dependencies that npm's hoisting was silently supplying, as part of the monorepo's cutover to pnpm.

  Under npm, a package could import a module it never declared and still resolve it, because npm flattens everything into the workspace-root `node_modules`. pnpm's strict, isolated linking gives a package only what it declares — so each of these was a latent bug that happened to work. They are fixed here independently of the package manager; nothing about the published API changes.

  Added declarations: `@types/mssql` (codegen-lib, sqlserver-dataprovider, testing-cli, testing-integration, react-test-harness), `@types/pg` (codegen-lib), `@types/express` (messaging-adapters, server-extensions-core), `@types/fs-extra` (codegen-lib), `@types/babel__traverse` (react-linter), `ora` (ai-cli), `glob` (react-test-harness), `tslib` (ng-bootstrap, which compiles with `importHelpers`), `@auth0/auth0-spa-js` (ng-auth-services), `@memberjunction/core-entities` + `@memberjunction/global` + `@memberjunction/aiengine` (cli), and `@memberjunction/ng-react` (ng-explorer-core, reached from a generated file).

  Two changes are more than a declaration:
  - **`@memberjunction/server`**: `@types/express` moves `^4.17.25` → `^5.0.6`. The package declares `express@^5.2.1` at runtime, so it was only compiling because hoisting supplied the v5 types that six sibling packages declare. The types now match the express it actually runs.
  - **`@memberjunction/ng-auth-services`**: `angularProviderFactory` gains an explicit `Provider[]` return type. Declaring `@auth0/auth0-spa-js` alone does not resolve TS2742 — the emitted declaration file still needed a nameable type rather than one inferred through a transitive package path.
  - **`@memberjunction/scheduled-actions-server`**: drops `@types/axios`, a deprecated stub package that carries no type definitions; its presence made TypeScript auto-include it and then fail to find any types. axios ships its own.

- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [fe7bd9d]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [27e4d09]
- Updated dependencies [0acf96e]
- Updated dependencies [8d0d45a]
- Updated dependencies [1100077]
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/actions@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/sqlserver-dataprovider@6.1.0-edge.0
  - @memberjunction/core-actions@6.1.0-edge.0
  - @memberjunction/ai-agents@6.1.0-edge.0
  - @memberjunction/ai-core-plus@6.1.0-edge.0
  - @memberjunction/ai-prompts@6.1.0-edge.0
  - @memberjunction/core-entities-server@6.1.0-edge.0
  - @memberjunction/ai@6.1.0-edge.0
  - @memberjunction/ai-anthropic@6.1.0-edge.0
  - @memberjunction/ai-betty-bot@6.1.0-edge.0
  - @memberjunction/ai-cerebras@6.1.0-edge.0
  - @memberjunction/ai-groq@6.1.0-edge.0
  - @memberjunction/ai-mistral@6.1.0-edge.0
  - @memberjunction/ai-openai@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ai-agents@6.0.0
  - @memberjunction/ai-core-plus@6.0.0
  - @memberjunction/ai-prompts@6.0.0
  - @memberjunction/core-actions@6.0.0
  - @memberjunction/actions@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/core-entities-server@6.0.0
  - @memberjunction/sqlserver-dataprovider@6.0.0
  - @memberjunction/ai@6.0.0
  - @memberjunction/ai-anthropic@6.0.0
  - @memberjunction/ai-betty-bot@6.0.0
  - @memberjunction/ai-cerebras@6.0.0
  - @memberjunction/ai-groq@6.0.0
  - @memberjunction/ai-mistral@6.0.0
  - @memberjunction/ai-openai@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [c382605]
- Updated dependencies [a8fc549]
  - @memberjunction/ai-agents@5.51.0
  - @memberjunction/core@5.51.0
  - @memberjunction/core-actions@5.51.0
  - @memberjunction/ai-core-plus@5.51.0
  - @memberjunction/ai-prompts@5.51.0
  - @memberjunction/actions@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/core-entities-server@5.51.0
  - @memberjunction/sqlserver-dataprovider@5.51.0
  - @memberjunction/ai@5.51.0
  - @memberjunction/ai-anthropic@5.51.0
  - @memberjunction/ai-betty-bot@5.51.0
  - @memberjunction/ai-cerebras@5.51.0
  - @memberjunction/ai-groq@5.51.0
  - @memberjunction/ai-mistral@5.51.0
  - @memberjunction/ai-openai@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [c221553]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/ai-agents@5.50.0
  - @memberjunction/ai-core-plus@5.50.0
  - @memberjunction/ai-prompts@5.50.0
  - @memberjunction/ai@5.50.0
  - @memberjunction/core-entities-server@5.50.0
  - @memberjunction/core-actions@5.50.0
  - @memberjunction/actions@5.50.0
  - @memberjunction/sqlserver-dataprovider@5.50.0
  - @memberjunction/ai-anthropic@5.50.0
  - @memberjunction/ai-betty-bot@5.50.0
  - @memberjunction/ai-cerebras@5.50.0
  - @memberjunction/ai-groq@5.50.0
  - @memberjunction/ai-mistral@5.50.0
  - @memberjunction/ai-openai@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [7af258e]
- Updated dependencies [ea945da]
- Updated dependencies [7db8ef5]
- Updated dependencies [505c8b5]
- Updated dependencies [a9ec419]
- Updated dependencies [6c910ef]
- Updated dependencies [42a680a]
- Updated dependencies [1a15bd2]
- Updated dependencies [b52ffa8]
- Updated dependencies [85575cf]
- Updated dependencies [9fb3fda]
- Updated dependencies [5473e9a]
- Updated dependencies [9e2278c]
- Updated dependencies [bc388e3]
- Updated dependencies [42fc86b]
- Updated dependencies [373c5f6]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [15e3017]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/ai-agents@5.49.0
  - @memberjunction/ai-core-plus@5.49.0
  - @memberjunction/ai-prompts@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/core-entities-server@5.49.0
  - @memberjunction/core-actions@5.49.0
  - @memberjunction/ai-mistral@5.49.0
  - @memberjunction/actions@5.49.0
  - @memberjunction/ai@5.49.0
  - @memberjunction/ai-anthropic@5.49.0
  - @memberjunction/ai-betty-bot@5.49.0
  - @memberjunction/ai-cerebras@5.49.0
  - @memberjunction/ai-groq@5.49.0
  - @memberjunction/ai-openai@5.49.0
  - @memberjunction/sqlserver-dataprovider@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [2143b98]
- Updated dependencies [c20723a]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/ai-agents@5.48.0
  - @memberjunction/ai@5.48.0
  - @memberjunction/core-actions@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/core-entities-server@5.48.0
  - @memberjunction/sqlserver-dataprovider@5.48.0
  - @memberjunction/ai-core-plus@5.48.0
  - @memberjunction/ai-prompts@5.48.0
  - @memberjunction/actions@5.48.0
  - @memberjunction/ai-anthropic@5.48.0
  - @memberjunction/ai-betty-bot@5.48.0
  - @memberjunction/ai-cerebras@5.48.0
  - @memberjunction/ai-groq@5.48.0
  - @memberjunction/ai-mistral@5.48.0
  - @memberjunction/ai-openai@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
- Updated dependencies [936a286]
  - @memberjunction/core@5.47.0
  - @memberjunction/sqlserver-dataprovider@5.47.0
  - @memberjunction/ai-agents@5.47.0
  - @memberjunction/ai-core-plus@5.47.0
  - @memberjunction/ai-prompts@5.47.0
  - @memberjunction/core-actions@5.47.0
  - @memberjunction/actions@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/core-entities-server@5.47.0
  - @memberjunction/ai@5.47.0
  - @memberjunction/ai-anthropic@5.47.0
  - @memberjunction/ai-betty-bot@5.47.0
  - @memberjunction/ai-cerebras@5.47.0
  - @memberjunction/ai-groq@5.47.0
  - @memberjunction/ai-mistral@5.47.0
  - @memberjunction/ai-openai@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ai-agents@5.46.0
  - @memberjunction/ai-prompts@5.46.0
  - @memberjunction/ai-core-plus@5.46.0
  - @memberjunction/core-actions@5.46.0
  - @memberjunction/actions@5.46.0
  - @memberjunction/core-entities-server@5.46.0
  - @memberjunction/sqlserver-dataprovider@5.46.0
  - @memberjunction/ai@5.46.0
  - @memberjunction/ai-anthropic@5.46.0
  - @memberjunction/ai-betty-bot@5.46.0
  - @memberjunction/ai-cerebras@5.46.0
  - @memberjunction/ai-groq@5.46.0
  - @memberjunction/ai-mistral@5.46.0
  - @memberjunction/ai-openai@5.46.0

## 5.45.1

### Patch Changes

- Updated dependencies [572d219]
  - @memberjunction/ai-core-plus@5.45.1
  - @memberjunction/ai-agents@5.45.1
  - @memberjunction/ai-prompts@5.45.1
  - @memberjunction/core-actions@5.45.1
  - @memberjunction/core-entities-server@5.45.1
  - @memberjunction/sqlserver-dataprovider@5.45.1
  - @memberjunction/ai@5.45.1
  - @memberjunction/ai-anthropic@5.45.1
  - @memberjunction/ai-betty-bot@5.45.1
  - @memberjunction/ai-cerebras@5.45.1
  - @memberjunction/ai-groq@5.45.1
  - @memberjunction/ai-mistral@5.45.1
  - @memberjunction/ai-openai@5.45.1
  - @memberjunction/actions@5.45.1
  - @memberjunction/core@5.45.1
  - @memberjunction/core-entities@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [19ec4b0]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [ad9f4a3]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/core-entities-server@5.45.0
  - @memberjunction/ai-agents@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/ai-core-plus@5.45.0
  - @memberjunction/ai-prompts@5.45.0
  - @memberjunction/core-actions@5.45.0
  - @memberjunction/actions@5.45.0
  - @memberjunction/sqlserver-dataprovider@5.45.0
  - @memberjunction/ai@5.45.0
  - @memberjunction/ai-anthropic@5.45.0
  - @memberjunction/ai-betty-bot@5.45.0
  - @memberjunction/ai-cerebras@5.45.0
  - @memberjunction/ai-groq@5.45.0
  - @memberjunction/ai-mistral@5.45.0
  - @memberjunction/ai-openai@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [eb38a42]
- Updated dependencies [3633fbb]
- Updated dependencies [d88568e]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [91842c3]
- Updated dependencies [89ea055]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/ai-agents@5.44.0
  - @memberjunction/ai-core-plus@5.44.0
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core-entities-server@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/ai@5.44.0
  - @memberjunction/ai-openai@5.44.0
  - @memberjunction/ai-mistral@5.44.0
  - @memberjunction/core-actions@5.44.0
  - @memberjunction/ai-prompts@5.44.0
  - @memberjunction/sqlserver-dataprovider@5.44.0
  - @memberjunction/actions@5.44.0
  - @memberjunction/ai-anthropic@5.44.0
  - @memberjunction/ai-betty-bot@5.44.0
  - @memberjunction/ai-cerebras@5.44.0
  - @memberjunction/ai-groq@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [aa21fef]
- Updated dependencies [9f6aa87]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [4e05350]
  - @memberjunction/core@5.43.0
  - @memberjunction/ai-agents@5.43.0
  - @memberjunction/ai-core-plus@5.43.0
  - @memberjunction/actions@5.43.0
  - @memberjunction/ai-prompts@5.43.0
  - @memberjunction/ai@5.43.0
  - @memberjunction/ai-openai@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/sqlserver-dataprovider@5.43.0
  - @memberjunction/core-actions@5.43.0
  - @memberjunction/core-entities-server@5.43.0
  - @memberjunction/ai-anthropic@5.43.0
  - @memberjunction/ai-betty-bot@5.43.0
  - @memberjunction/ai-cerebras@5.43.0
  - @memberjunction/ai-groq@5.43.0
  - @memberjunction/ai-mistral@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [256ab06]
- Updated dependencies [c871a4d]
- Updated dependencies [9b9b484]
- Updated dependencies [d185a5c]
- Updated dependencies [e7c2437]
- Updated dependencies [37c73f6]
- Updated dependencies [0c6bf61]
- Updated dependencies [5ada858]
- Updated dependencies [78f834d]
- Updated dependencies [4ec1732]
- Updated dependencies [008f449]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
  - @memberjunction/ai-agents@5.42.0
  - @memberjunction/ai-core-plus@5.42.0
  - @memberjunction/ai-prompts@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/actions@5.42.0
  - @memberjunction/core-actions@5.42.0
  - @memberjunction/sqlserver-dataprovider@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/core-entities-server@5.42.0
  - @memberjunction/ai@5.42.0
  - @memberjunction/ai-anthropic@5.42.0
  - @memberjunction/ai-betty-bot@5.42.0
  - @memberjunction/ai-cerebras@5.42.0
  - @memberjunction/ai-groq@5.42.0
  - @memberjunction/ai-mistral@5.42.0
  - @memberjunction/ai-openai@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [6f227ab]
- Updated dependencies [1e81848]
- Updated dependencies [2e48d1a]
- Updated dependencies [84089ae]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
- Updated dependencies [1568bae]
- Updated dependencies [4b3fb9d]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/core-entities-server@5.41.0
  - @memberjunction/ai-agents@5.41.0
  - @memberjunction/ai@5.41.0
  - @memberjunction/ai-core-plus@5.41.0
  - @memberjunction/ai-openai@5.41.0
  - @memberjunction/core-actions@5.41.0
  - @memberjunction/ai-prompts@5.41.0
  - @memberjunction/actions@5.41.0
  - @memberjunction/sqlserver-dataprovider@5.41.0
  - @memberjunction/ai-anthropic@5.41.0
  - @memberjunction/ai-betty-bot@5.41.0
  - @memberjunction/ai-cerebras@5.41.0
  - @memberjunction/ai-groq@5.41.0
  - @memberjunction/ai-mistral@5.41.0

## 5.40.2

### Patch Changes

- Updated dependencies [da2ee38]
  - @memberjunction/core-entities-server@5.40.2
  - @memberjunction/ai-agents@5.40.2
  - @memberjunction/sqlserver-dataprovider@5.40.2
  - @memberjunction/core-actions@5.40.2
  - @memberjunction/ai@5.40.2
  - @memberjunction/ai-core-plus@5.40.2
  - @memberjunction/ai-prompts@5.40.2
  - @memberjunction/ai-anthropic@5.40.2
  - @memberjunction/ai-betty-bot@5.40.2
  - @memberjunction/ai-cerebras@5.40.2
  - @memberjunction/ai-groq@5.40.2
  - @memberjunction/ai-mistral@5.40.2
  - @memberjunction/ai-openai@5.40.2
  - @memberjunction/actions@5.40.2
  - @memberjunction/core@5.40.2
  - @memberjunction/core-entities@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ai-agents@5.40.1
  - @memberjunction/ai-core-plus@5.40.1
  - @memberjunction/ai-prompts@5.40.1
  - @memberjunction/core-actions@5.40.1
  - @memberjunction/actions@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/core-entities-server@5.40.1
  - @memberjunction/sqlserver-dataprovider@5.40.1
  - @memberjunction/ai@5.40.1
  - @memberjunction/ai-anthropic@5.40.1
  - @memberjunction/ai-betty-bot@5.40.1
  - @memberjunction/ai-cerebras@5.40.1
  - @memberjunction/ai-groq@5.40.1
  - @memberjunction/ai-mistral@5.40.1
  - @memberjunction/ai-openai@5.40.1

## 5.40.0

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [f2cca15]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
- Updated dependencies [6ea4de7]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/sqlserver-dataprovider@5.40.0
  - @memberjunction/ai-agents@5.40.0
  - @memberjunction/core-actions@5.40.0
  - @memberjunction/ai-core-plus@5.40.0
  - @memberjunction/ai-prompts@5.40.0
  - @memberjunction/actions@5.40.0
  - @memberjunction/core-entities-server@5.40.0
  - @memberjunction/ai@5.40.0
  - @memberjunction/ai-anthropic@5.40.0
  - @memberjunction/ai-betty-bot@5.40.0
  - @memberjunction/ai-cerebras@5.40.0
  - @memberjunction/ai-groq@5.40.0
  - @memberjunction/ai-mistral@5.40.0
  - @memberjunction/ai-openai@5.40.0

## 5.39.0

### Patch Changes

- Updated dependencies [26761b8]
- Updated dependencies [3d4510c]
- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [7dfacc7]
- Updated dependencies [eaee99f]
- Updated dependencies [3c53858]
- Updated dependencies [d1cc0ad]
- Updated dependencies [db4addf]
- Updated dependencies [8c39dd9]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [a2aecc7]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/actions@5.39.0
  - @memberjunction/ai-agents@5.39.0
  - @memberjunction/core@5.39.0
  - @memberjunction/sqlserver-dataprovider@5.39.0
  - @memberjunction/ai-core-plus@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/core-actions@5.39.0
  - @memberjunction/core-entities-server@5.39.0
  - @memberjunction/ai-prompts@5.39.0
  - @memberjunction/ai@5.39.0
  - @memberjunction/ai-anthropic@5.39.0
  - @memberjunction/ai-cerebras@5.39.0
  - @memberjunction/ai-groq@5.39.0
  - @memberjunction/ai-openai@5.39.0
  - @memberjunction/ai-betty-bot@5.39.0
  - @memberjunction/ai-mistral@5.39.0

## 5.38.0

### Patch Changes

- Updated dependencies [6b6c321]
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [8bd97f3]
- Updated dependencies [6a3ac36]
- Updated dependencies [918d663]
- Updated dependencies [c0b40c0]
- Updated dependencies [b2e6782]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/ai-agents@5.38.0
  - @memberjunction/ai-core-plus@5.38.0
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/core-actions@5.38.0
  - @memberjunction/core-entities-server@5.38.0
  - @memberjunction/sqlserver-dataprovider@5.38.0
  - @memberjunction/ai-prompts@5.38.0
  - @memberjunction/actions@5.38.0
  - @memberjunction/ai@5.38.0
  - @memberjunction/ai-anthropic@5.38.0
  - @memberjunction/ai-betty-bot@5.38.0
  - @memberjunction/ai-cerebras@5.38.0
  - @memberjunction/ai-groq@5.38.0
  - @memberjunction/ai-mistral@5.38.0
  - @memberjunction/ai-openai@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [e32f21f]
- Updated dependencies [22b775f]
- Updated dependencies [1af94d0]
- Updated dependencies [4f15f31]
  - @memberjunction/core-actions@5.37.0
  - @memberjunction/ai-core-plus@5.37.0
  - @memberjunction/actions@5.37.0
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/ai-agents@5.37.0
  - @memberjunction/ai-prompts@5.37.0
  - @memberjunction/core-entities-server@5.37.0
  - @memberjunction/sqlserver-dataprovider@5.37.0
  - @memberjunction/ai@5.37.0
  - @memberjunction/ai-anthropic@5.37.0
  - @memberjunction/ai-betty-bot@5.37.0
  - @memberjunction/ai-cerebras@5.37.0
  - @memberjunction/ai-groq@5.37.0
  - @memberjunction/ai-mistral@5.37.0
  - @memberjunction/ai-openai@5.37.0

## 5.36.0

### Patch Changes

- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/core-actions@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ai-agents@5.36.0
  - @memberjunction/ai-core-plus@5.36.0
  - @memberjunction/ai-prompts@5.36.0
  - @memberjunction/actions@5.36.0
  - @memberjunction/core-entities-server@5.36.0
  - @memberjunction/sqlserver-dataprovider@5.36.0
  - @memberjunction/ai@5.36.0
  - @memberjunction/ai-anthropic@5.36.0
  - @memberjunction/ai-betty-bot@5.36.0
  - @memberjunction/ai-cerebras@5.36.0
  - @memberjunction/ai-groq@5.36.0
  - @memberjunction/ai-mistral@5.36.0
  - @memberjunction/ai-openai@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [e9d4b1c]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/core-actions@5.35.0
  - @memberjunction/ai-agents@5.35.0
  - @memberjunction/ai-core-plus@5.35.0
  - @memberjunction/ai-prompts@5.35.0
  - @memberjunction/core-entities-server@5.35.0
  - @memberjunction/sqlserver-dataprovider@5.35.0
  - @memberjunction/actions@5.35.0
  - @memberjunction/ai@5.35.0
  - @memberjunction/ai-anthropic@5.35.0
  - @memberjunction/ai-betty-bot@5.35.0
  - @memberjunction/ai-cerebras@5.35.0
  - @memberjunction/ai-groq@5.35.0
  - @memberjunction/ai-mistral@5.35.0
  - @memberjunction/ai-openai@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
- Updated dependencies [5abf790]
  - @memberjunction/core@5.34.1
  - @memberjunction/ai-agents@5.34.1
  - @memberjunction/ai-core-plus@5.34.1
  - @memberjunction/ai-prompts@5.34.1
  - @memberjunction/core-actions@5.34.1
  - @memberjunction/actions@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/core-entities-server@5.34.1
  - @memberjunction/sqlserver-dataprovider@5.34.1
  - @memberjunction/ai@5.34.1
  - @memberjunction/ai-anthropic@5.34.1
  - @memberjunction/ai-betty-bot@5.34.1
  - @memberjunction/ai-cerebras@5.34.1
  - @memberjunction/ai-groq@5.34.1
  - @memberjunction/ai-mistral@5.34.1
  - @memberjunction/ai-openai@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [4b8d9ed]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [7ccaf70]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/core-entities-server@5.34.0
  - @memberjunction/ai-agents@5.34.0
  - @memberjunction/ai-core-plus@5.34.0
  - @memberjunction/ai-prompts@5.34.0
  - @memberjunction/ai-betty-bot@5.34.0
  - @memberjunction/ai-cerebras@5.34.0
  - @memberjunction/ai-groq@5.34.0
  - @memberjunction/core-actions@5.34.0
  - @memberjunction/actions@5.34.0
  - @memberjunction/sqlserver-dataprovider@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/ai@5.34.0
  - @memberjunction/ai-anthropic@5.34.0
  - @memberjunction/ai-mistral@5.34.0
  - @memberjunction/ai-openai@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [312fcee]
- Updated dependencies [7e4957d]
- Updated dependencies [7716c98]
  - @memberjunction/core@5.33.0
  - @memberjunction/core-entities-server@5.33.0
  - @memberjunction/sqlserver-dataprovider@5.33.0
  - @memberjunction/core-actions@5.33.0
  - @memberjunction/ai-prompts@5.33.0
  - @memberjunction/ai-agents@5.33.0
  - @memberjunction/ai-core-plus@5.33.0
  - @memberjunction/actions@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/ai@5.33.0
  - @memberjunction/ai-anthropic@5.33.0
  - @memberjunction/ai-betty-bot@5.33.0
  - @memberjunction/ai-cerebras@5.33.0
  - @memberjunction/ai-groq@5.33.0
  - @memberjunction/ai-mistral@5.33.0
  - @memberjunction/ai-openai@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/core-actions@5.32.0
  - @memberjunction/ai-agents@5.32.0
  - @memberjunction/ai-core-plus@5.32.0
  - @memberjunction/ai-prompts@5.32.0
  - @memberjunction/actions@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/core-entities-server@5.32.0
  - @memberjunction/sqlserver-dataprovider@5.32.0
  - @memberjunction/ai@5.32.0
  - @memberjunction/ai-anthropic@5.32.0
  - @memberjunction/ai-betty-bot@5.32.0
  - @memberjunction/ai-cerebras@5.32.0
  - @memberjunction/ai-groq@5.32.0
  - @memberjunction/ai-mistral@5.32.0
  - @memberjunction/ai-openai@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/core-entities-server@5.31.0
  - @memberjunction/ai-agents@5.31.0
  - @memberjunction/ai@5.31.0
  - @memberjunction/ai-core-plus@5.31.0
  - @memberjunction/ai-prompts@5.31.0
  - @memberjunction/ai-anthropic@5.31.0
  - @memberjunction/ai-betty-bot@5.31.0
  - @memberjunction/ai-cerebras@5.31.0
  - @memberjunction/ai-groq@5.31.0
  - @memberjunction/ai-mistral@5.31.0
  - @memberjunction/ai-openai@5.31.0
  - @memberjunction/core-actions@5.31.0
  - @memberjunction/actions@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/sqlserver-dataprovider@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ai-agents@5.30.1
- @memberjunction/ai@5.30.1
- @memberjunction/ai-core-plus@5.30.1
- @memberjunction/ai-prompts@5.30.1
- @memberjunction/ai-anthropic@5.30.1
- @memberjunction/ai-betty-bot@5.30.1
- @memberjunction/ai-cerebras@5.30.1
- @memberjunction/ai-groq@5.30.1
- @memberjunction/ai-mistral@5.30.1
- @memberjunction/ai-openai@5.30.1
- @memberjunction/core-actions@5.30.1
- @memberjunction/actions@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/core-entities-server@5.30.1
- @memberjunction/sqlserver-dataprovider@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
- Updated dependencies [216ddc3]
  - @memberjunction/ai-agents@5.30.0
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core-entities-server@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/actions@5.30.0
  - @memberjunction/core-actions@5.30.0
  - @memberjunction/ai-core-plus@5.30.0
  - @memberjunction/ai-prompts@5.30.0
  - @memberjunction/sqlserver-dataprovider@5.30.0
  - @memberjunction/ai@5.30.0
  - @memberjunction/ai-anthropic@5.30.0
  - @memberjunction/ai-betty-bot@5.30.0
  - @memberjunction/ai-cerebras@5.30.0
  - @memberjunction/ai-groq@5.30.0
  - @memberjunction/ai-mistral@5.30.0
  - @memberjunction/ai-openai@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
- Updated dependencies [98bad3a]
  - @memberjunction/core@5.29.0
  - @memberjunction/core-entities-server@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ai-agents@5.29.0
  - @memberjunction/ai-core-plus@5.29.0
  - @memberjunction/ai-prompts@5.29.0
  - @memberjunction/core-actions@5.29.0
  - @memberjunction/actions@5.29.0
  - @memberjunction/sqlserver-dataprovider@5.29.0
  - @memberjunction/ai@5.29.0
  - @memberjunction/ai-anthropic@5.29.0
  - @memberjunction/ai-betty-bot@5.29.0
  - @memberjunction/ai-cerebras@5.29.0
  - @memberjunction/ai-groq@5.29.0
  - @memberjunction/ai-mistral@5.29.0
  - @memberjunction/ai-openai@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [fdab4bb]
- Updated dependencies [115e4da]
  - @memberjunction/ai-prompts@5.28.0
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/core-actions@5.28.0
  - @memberjunction/ai-agents@5.28.0
  - @memberjunction/actions@5.28.0
  - @memberjunction/core-entities-server@5.28.0
  - @memberjunction/ai-core-plus@5.28.0
  - @memberjunction/sqlserver-dataprovider@5.28.0
  - @memberjunction/ai@5.28.0
  - @memberjunction/ai-anthropic@5.28.0
  - @memberjunction/ai-betty-bot@5.28.0
  - @memberjunction/ai-cerebras@5.28.0
  - @memberjunction/ai-groq@5.28.0
  - @memberjunction/ai-mistral@5.28.0
  - @memberjunction/ai-openai@5.28.0

## 5.27.1

### Patch Changes

- @memberjunction/ai-agents@5.27.1
- @memberjunction/ai@5.27.1
- @memberjunction/ai-core-plus@5.27.1
- @memberjunction/ai-prompts@5.27.1
- @memberjunction/ai-anthropic@5.27.1
- @memberjunction/ai-betty-bot@5.27.1
- @memberjunction/ai-cerebras@5.27.1
- @memberjunction/ai-groq@5.27.1
- @memberjunction/ai-mistral@5.27.1
- @memberjunction/ai-openai@5.27.1
- @memberjunction/core-actions@5.27.1
- @memberjunction/actions@5.27.1
- @memberjunction/core@5.27.1
- @memberjunction/core-entities@5.27.1
- @memberjunction/core-entities-server@5.27.1
- @memberjunction/sqlserver-dataprovider@5.27.1

## 5.27.0

### Patch Changes

- Updated dependencies [4357090]
  - @memberjunction/core-entities-server@5.27.0
  - @memberjunction/core-actions@5.27.0
  - @memberjunction/sqlserver-dataprovider@5.27.0
  - @memberjunction/ai-agents@5.27.0
  - @memberjunction/ai@5.27.0
  - @memberjunction/ai-core-plus@5.27.0
  - @memberjunction/ai-prompts@5.27.0
  - @memberjunction/ai-anthropic@5.27.0
  - @memberjunction/ai-betty-bot@5.27.0
  - @memberjunction/ai-cerebras@5.27.0
  - @memberjunction/ai-groq@5.27.0
  - @memberjunction/ai-mistral@5.27.0
  - @memberjunction/ai-openai@5.27.0
  - @memberjunction/actions@5.27.0
  - @memberjunction/core@5.27.0
  - @memberjunction/core-entities@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/ai-agents@5.26.0
  - @memberjunction/core-actions@5.26.0
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ai-core-plus@5.26.0
  - @memberjunction/ai-prompts@5.26.0
  - @memberjunction/actions@5.26.0
  - @memberjunction/core-entities-server@5.26.0
  - @memberjunction/sqlserver-dataprovider@5.26.0
  - @memberjunction/ai@5.26.0
  - @memberjunction/ai-anthropic@5.26.0
  - @memberjunction/ai-betty-bot@5.26.0
  - @memberjunction/ai-cerebras@5.26.0
  - @memberjunction/ai-groq@5.26.0
  - @memberjunction/ai-mistral@5.26.0
  - @memberjunction/ai-openai@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [d6370e8]
- Updated dependencies [008a62d]
- Updated dependencies [7ddf732]
- Updated dependencies [62af878]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/core-entities-server@5.25.0
  - @memberjunction/actions@5.25.0
  - @memberjunction/ai-agents@5.25.0
  - @memberjunction/ai-core-plus@5.25.0
  - @memberjunction/ai-prompts@5.25.0
  - @memberjunction/core-actions@5.25.0
  - @memberjunction/sqlserver-dataprovider@5.25.0
  - @memberjunction/ai@5.25.0
  - @memberjunction/ai-anthropic@5.25.0
  - @memberjunction/ai-betty-bot@5.25.0
  - @memberjunction/ai-cerebras@5.25.0
  - @memberjunction/ai-groq@5.25.0
  - @memberjunction/ai-mistral@5.25.0
  - @memberjunction/ai-openai@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/ai-agents@5.24.0
  - @memberjunction/ai-core-plus@5.24.0
  - @memberjunction/ai-prompts@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/core-entities-server@5.24.0
  - @memberjunction/core-actions@5.24.0
  - @memberjunction/actions@5.24.0
  - @memberjunction/sqlserver-dataprovider@5.24.0
  - @memberjunction/ai@5.24.0
  - @memberjunction/ai-anthropic@5.24.0
  - @memberjunction/ai-betty-bot@5.24.0
  - @memberjunction/ai-cerebras@5.24.0
  - @memberjunction/ai-groq@5.24.0
  - @memberjunction/ai-mistral@5.24.0
  - @memberjunction/ai-openai@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
- Updated dependencies [1d1e02e]
  - @memberjunction/core@5.23.0
  - @memberjunction/core-entities-server@5.23.0
  - @memberjunction/ai-agents@5.23.0
  - @memberjunction/ai-prompts@5.23.0
  - @memberjunction/sqlserver-dataprovider@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ai-core-plus@5.23.0
  - @memberjunction/core-actions@5.23.0
  - @memberjunction/actions@5.23.0
  - @memberjunction/ai@5.23.0
  - @memberjunction/ai-anthropic@5.23.0
  - @memberjunction/ai-betty-bot@5.23.0
  - @memberjunction/ai-cerebras@5.23.0
  - @memberjunction/ai-groq@5.23.0
  - @memberjunction/ai-mistral@5.23.0
  - @memberjunction/ai-openai@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [0b23772]
- Updated dependencies [cf91278]
- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [21e0b69]
- Updated dependencies [a42aba6]
  - @memberjunction/ai-core-plus@5.22.0
  - @memberjunction/ai-prompts@5.22.0
  - @memberjunction/ai-agents@5.22.0
  - @memberjunction/core@5.22.0
  - @memberjunction/core-actions@5.22.0
  - @memberjunction/actions@5.22.0
  - @memberjunction/core-entities-server@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/sqlserver-dataprovider@5.22.0
  - @memberjunction/ai@5.22.0
  - @memberjunction/ai-anthropic@5.22.0
  - @memberjunction/ai-betty-bot@5.22.0
  - @memberjunction/ai-cerebras@5.22.0
  - @memberjunction/ai-groq@5.22.0
  - @memberjunction/ai-mistral@5.22.0
  - @memberjunction/ai-openai@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
- Updated dependencies [b29716c]
- Updated dependencies [76cd2bc]
- Updated dependencies [845c980]
  - @memberjunction/core@5.21.0
  - @memberjunction/core-entities-server@5.21.0
  - @memberjunction/ai-agents@5.21.0
  - @memberjunction/ai-core-plus@5.21.0
  - @memberjunction/ai-prompts@5.21.0
  - @memberjunction/sqlserver-dataprovider@5.21.0
  - @memberjunction/core-actions@5.21.0
  - @memberjunction/actions@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/ai@5.21.0
  - @memberjunction/ai-anthropic@5.21.0
  - @memberjunction/ai-betty-bot@5.21.0
  - @memberjunction/ai-cerebras@5.21.0
  - @memberjunction/ai-groq@5.21.0
  - @memberjunction/ai-mistral@5.21.0
  - @memberjunction/ai-openai@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [7ab01a8]
- Updated dependencies [2298f8a]
  - @memberjunction/ai-agents@5.20.0
  - @memberjunction/core@5.20.0
  - @memberjunction/core-actions@5.20.0
  - @memberjunction/core-entities-server@5.20.0
  - @memberjunction/sqlserver-dataprovider@5.20.0
  - @memberjunction/ai-core-plus@5.20.0
  - @memberjunction/ai-prompts@5.20.0
  - @memberjunction/actions@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/ai@5.20.0
  - @memberjunction/ai-anthropic@5.20.0
  - @memberjunction/ai-betty-bot@5.20.0
  - @memberjunction/ai-cerebras@5.20.0
  - @memberjunction/ai-groq@5.20.0
  - @memberjunction/ai-mistral@5.20.0
  - @memberjunction/ai-openai@5.20.0

## 5.19.0

### Patch Changes

- Updated dependencies [f9001de]
  - @memberjunction/ai-agents@5.19.0
  - @memberjunction/core-actions@5.19.0
  - @memberjunction/ai@5.19.0
  - @memberjunction/ai-core-plus@5.19.0
  - @memberjunction/ai-prompts@5.19.0
  - @memberjunction/ai-anthropic@5.19.0
  - @memberjunction/ai-betty-bot@5.19.0
  - @memberjunction/ai-cerebras@5.19.0
  - @memberjunction/ai-groq@5.19.0
  - @memberjunction/ai-mistral@5.19.0
  - @memberjunction/ai-openai@5.19.0
  - @memberjunction/actions@5.19.0
  - @memberjunction/core@5.19.0
  - @memberjunction/core-entities@5.19.0
  - @memberjunction/core-entities-server@5.19.0
  - @memberjunction/sqlserver-dataprovider@5.19.0

## 5.18.0

### Patch Changes

- Updated dependencies [322dac6]
- Updated dependencies [931740a]
- Updated dependencies [5f91957]
- Updated dependencies [48f7296]
- Updated dependencies [ee4bf94]
  - @memberjunction/ai-agents@5.18.0
  - @memberjunction/ai-core-plus@5.18.0
  - @memberjunction/core-entities-server@5.18.0
  - @memberjunction/ai-prompts@5.18.0
  - @memberjunction/core-actions@5.18.0
  - @memberjunction/actions@5.18.0
  - @memberjunction/sqlserver-dataprovider@5.18.0
  - @memberjunction/ai@5.18.0
  - @memberjunction/ai-anthropic@5.18.0
  - @memberjunction/ai-betty-bot@5.18.0
  - @memberjunction/ai-cerebras@5.18.0
  - @memberjunction/ai-groq@5.18.0
  - @memberjunction/ai-mistral@5.18.0
  - @memberjunction/ai-openai@5.18.0
  - @memberjunction/core@5.18.0
  - @memberjunction/core-entities@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [4b6fd2a]
- Updated dependencies [9881045]
  - @memberjunction/core-entities-server@5.17.0
  - @memberjunction/core@5.17.0
  - @memberjunction/core-actions@5.17.0
  - @memberjunction/sqlserver-dataprovider@5.17.0
  - @memberjunction/ai-agents@5.17.0
  - @memberjunction/ai-core-plus@5.17.0
  - @memberjunction/ai-prompts@5.17.0
  - @memberjunction/actions@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/ai@5.17.0
  - @memberjunction/ai-anthropic@5.17.0
  - @memberjunction/ai-betty-bot@5.17.0
  - @memberjunction/ai-cerebras@5.17.0
  - @memberjunction/ai-groq@5.17.0
  - @memberjunction/ai-mistral@5.17.0
  - @memberjunction/ai-openai@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ai-agents@5.16.0
  - @memberjunction/ai-core-plus@5.16.0
  - @memberjunction/ai-prompts@5.16.0
  - @memberjunction/core-actions@5.16.0
  - @memberjunction/actions@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/core-entities-server@5.16.0
  - @memberjunction/sqlserver-dataprovider@5.16.0
  - @memberjunction/ai@5.16.0
  - @memberjunction/ai-anthropic@5.16.0
  - @memberjunction/ai-betty-bot@5.16.0
  - @memberjunction/ai-cerebras@5.16.0
  - @memberjunction/ai-groq@5.16.0
  - @memberjunction/ai-mistral@5.16.0
  - @memberjunction/ai-openai@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
- Updated dependencies [2488c5c]
- Updated dependencies [c3e8b94]
  - @memberjunction/core@5.15.0
  - @memberjunction/core-entities-server@5.15.0
  - @memberjunction/core-actions@5.15.0
  - @memberjunction/ai@5.15.0
  - @memberjunction/ai-core-plus@5.15.0
  - @memberjunction/ai-prompts@5.15.0
  - @memberjunction/ai-anthropic@5.15.0
  - @memberjunction/ai-betty-bot@5.15.0
  - @memberjunction/ai-cerebras@5.15.0
  - @memberjunction/ai-groq@5.15.0
  - @memberjunction/ai-mistral@5.15.0
  - @memberjunction/ai-openai@5.15.0
  - @memberjunction/ai-agents@5.15.0
  - @memberjunction/actions@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/sqlserver-dataprovider@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
- Updated dependencies [6489cd8]
  - @memberjunction/core@5.14.0
  - @memberjunction/ai-openai@5.14.0
  - @memberjunction/core-actions@5.14.0
  - @memberjunction/actions@5.14.0
  - @memberjunction/ai-agents@5.14.0
  - @memberjunction/ai-core-plus@5.14.0
  - @memberjunction/ai-prompts@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/core-entities-server@5.14.0
  - @memberjunction/sqlserver-dataprovider@5.14.0
  - @memberjunction/ai@5.14.0
  - @memberjunction/ai-anthropic@5.14.0
  - @memberjunction/ai-betty-bot@5.14.0
  - @memberjunction/ai-cerebras@5.14.0
  - @memberjunction/ai-groq@5.14.0
  - @memberjunction/ai-mistral@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/core-actions@5.13.0
  - @memberjunction/ai-agents@5.13.0
  - @memberjunction/ai-core-plus@5.13.0
  - @memberjunction/ai-prompts@5.13.0
  - @memberjunction/actions@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/core-entities-server@5.13.0
  - @memberjunction/sqlserver-dataprovider@5.13.0
  - @memberjunction/ai@5.13.0
  - @memberjunction/ai-anthropic@5.13.0
  - @memberjunction/ai-betty-bot@5.13.0
  - @memberjunction/ai-cerebras@5.13.0
  - @memberjunction/ai-groq@5.13.0
  - @memberjunction/ai-mistral@5.13.0
  - @memberjunction/ai-openai@5.13.0

## 5.12.0

### Patch Changes

- Updated dependencies [05f19ff]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/core-actions@5.12.0
  - @memberjunction/core-entities-server@5.12.0
  - @memberjunction/ai-agents@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/ai-core-plus@5.12.0
  - @memberjunction/ai-prompts@5.12.0
  - @memberjunction/actions@5.12.0
  - @memberjunction/sqlserver-dataprovider@5.12.0
  - @memberjunction/ai@5.12.0
  - @memberjunction/ai-anthropic@5.12.0
  - @memberjunction/ai-betty-bot@5.12.0
  - @memberjunction/ai-cerebras@5.12.0
  - @memberjunction/ai-groq@5.12.0
  - @memberjunction/ai-mistral@5.12.0
  - @memberjunction/ai-openai@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
- Updated dependencies [0dca9db]
  - @memberjunction/core@5.11.0
  - @memberjunction/sqlserver-dataprovider@5.11.0
  - @memberjunction/ai-agents@5.11.0
  - @memberjunction/ai-core-plus@5.11.0
  - @memberjunction/ai-prompts@5.11.0
  - @memberjunction/core-actions@5.11.0
  - @memberjunction/actions@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/core-entities-server@5.11.0
  - @memberjunction/ai@5.11.0
  - @memberjunction/ai-anthropic@5.11.0
  - @memberjunction/ai-betty-bot@5.11.0
  - @memberjunction/ai-cerebras@5.11.0
  - @memberjunction/ai-groq@5.11.0
  - @memberjunction/ai-mistral@5.11.0
  - @memberjunction/ai-openai@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ai-agents@5.10.1
- @memberjunction/ai@5.10.1
- @memberjunction/ai-core-plus@5.10.1
- @memberjunction/ai-prompts@5.10.1
- @memberjunction/ai-anthropic@5.10.1
- @memberjunction/ai-betty-bot@5.10.1
- @memberjunction/ai-cerebras@5.10.1
- @memberjunction/ai-groq@5.10.1
- @memberjunction/ai-mistral@5.10.1
- @memberjunction/ai-openai@5.10.1
- @memberjunction/core-actions@5.10.1
- @memberjunction/actions@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/core-entities-server@5.10.1
- @memberjunction/sqlserver-dataprovider@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ai-agents@5.10.0
  - @memberjunction/ai-core-plus@5.10.0
  - @memberjunction/ai-prompts@5.10.0
  - @memberjunction/core-actions@5.10.0
  - @memberjunction/actions@5.10.0
  - @memberjunction/core-entities-server@5.10.0
  - @memberjunction/sqlserver-dataprovider@5.10.0
  - @memberjunction/ai@5.10.0
  - @memberjunction/ai-anthropic@5.10.0
  - @memberjunction/ai-betty-bot@5.10.0
  - @memberjunction/ai-cerebras@5.10.0
  - @memberjunction/ai-groq@5.10.0
  - @memberjunction/ai-mistral@5.10.0
  - @memberjunction/ai-openai@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-actions@5.9.0
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/sqlserver-dataprovider@5.9.0
  - @memberjunction/ai-agents@5.9.0
  - @memberjunction/ai-core-plus@5.9.0
  - @memberjunction/ai-prompts@5.9.0
  - @memberjunction/actions@5.9.0
  - @memberjunction/core-entities-server@5.9.0
  - @memberjunction/ai@5.9.0
  - @memberjunction/ai-anthropic@5.9.0
  - @memberjunction/ai-betty-bot@5.9.0
  - @memberjunction/ai-cerebras@5.9.0
  - @memberjunction/ai-groq@5.9.0
  - @memberjunction/ai-mistral@5.9.0
  - @memberjunction/ai-openai@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/sqlserver-dataprovider@5.8.0
  - @memberjunction/ai-agents@5.8.0
  - @memberjunction/ai-core-plus@5.8.0
  - @memberjunction/ai-prompts@5.8.0
  - @memberjunction/core-actions@5.8.0
  - @memberjunction/actions@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/core-entities-server@5.8.0
  - @memberjunction/ai@5.8.0
  - @memberjunction/ai-anthropic@5.8.0
  - @memberjunction/ai-betty-bot@5.8.0
  - @memberjunction/ai-cerebras@5.8.0
  - @memberjunction/ai-groq@5.8.0
  - @memberjunction/ai-mistral@5.8.0
  - @memberjunction/ai-openai@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [f52e156]
- Updated dependencies [642c4df]
  - @memberjunction/ai@5.7.0
  - @memberjunction/ai-prompts@5.7.0
  - @memberjunction/ai-agents@5.7.0
  - @memberjunction/core@5.7.0
  - @memberjunction/ai-core-plus@5.7.0
  - @memberjunction/ai-anthropic@5.7.0
  - @memberjunction/ai-betty-bot@5.7.0
  - @memberjunction/ai-cerebras@5.7.0
  - @memberjunction/ai-groq@5.7.0
  - @memberjunction/ai-mistral@5.7.0
  - @memberjunction/ai-openai@5.7.0
  - @memberjunction/core-actions@5.7.0
  - @memberjunction/actions@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/core-entities-server@5.7.0
  - @memberjunction/sqlserver-dataprovider@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [cf9ac82]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/core-actions@5.6.0
  - @memberjunction/ai-agents@5.6.0
  - @memberjunction/ai-core-plus@5.6.0
  - @memberjunction/ai-prompts@5.6.0
  - @memberjunction/actions@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/core-entities-server@5.6.0
  - @memberjunction/sqlserver-dataprovider@5.6.0
  - @memberjunction/ai@5.6.0
  - @memberjunction/ai-anthropic@5.6.0
  - @memberjunction/ai-betty-bot@5.6.0
  - @memberjunction/ai-cerebras@5.6.0
  - @memberjunction/ai-groq@5.6.0
  - @memberjunction/ai-mistral@5.6.0
  - @memberjunction/ai-openai@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [2973c64]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/sqlserver-dataprovider@5.5.0
  - @memberjunction/ai-agents@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/core-entities-server@5.5.0
  - @memberjunction/ai@5.5.0
  - @memberjunction/ai-core-plus@5.5.0
  - @memberjunction/ai-prompts@5.5.0
  - @memberjunction/ai-anthropic@5.5.0
  - @memberjunction/ai-betty-bot@5.5.0
  - @memberjunction/ai-cerebras@5.5.0
  - @memberjunction/ai-groq@5.5.0
  - @memberjunction/ai-mistral@5.5.0
  - @memberjunction/ai-openai@5.5.0
  - @memberjunction/core-actions@5.5.0
  - @memberjunction/actions@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ai-agents@5.4.1
- @memberjunction/ai@5.4.1
- @memberjunction/ai-core-plus@5.4.1
- @memberjunction/ai-prompts@5.4.1
- @memberjunction/ai-anthropic@5.4.1
- @memberjunction/ai-betty-bot@5.4.1
- @memberjunction/ai-cerebras@5.4.1
- @memberjunction/ai-groq@5.4.1
- @memberjunction/ai-mistral@5.4.1
- @memberjunction/ai-openai@5.4.1
- @memberjunction/core-actions@5.4.1
- @memberjunction/actions@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/core-entities-server@5.4.1
- @memberjunction/sqlserver-dataprovider@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [c9a760c]
- Updated dependencies [bc993b8]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ai-agents@5.4.0
  - @memberjunction/ai-core-plus@5.4.0
  - @memberjunction/ai-prompts@5.4.0
  - @memberjunction/core-actions@5.4.0
  - @memberjunction/actions@5.4.0
  - @memberjunction/core-entities-server@5.4.0
  - @memberjunction/sqlserver-dataprovider@5.4.0
  - @memberjunction/ai@5.4.0
  - @memberjunction/ai-anthropic@5.4.0
  - @memberjunction/ai-betty-bot@5.4.0
  - @memberjunction/ai-cerebras@5.4.0
  - @memberjunction/ai-groq@5.4.0
  - @memberjunction/ai-mistral@5.4.0
  - @memberjunction/ai-openai@5.4.0
  - @memberjunction/core@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ai-agents@5.3.1
- @memberjunction/ai@5.3.1
- @memberjunction/ai-core-plus@5.3.1
- @memberjunction/ai-prompts@5.3.1
- @memberjunction/ai-anthropic@5.3.1
- @memberjunction/ai-betty-bot@5.3.1
- @memberjunction/ai-cerebras@5.3.1
- @memberjunction/ai-groq@5.3.1
- @memberjunction/ai-mistral@5.3.1
- @memberjunction/ai-openai@5.3.1
- @memberjunction/core-actions@5.3.1
- @memberjunction/actions@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/core-entities-server@5.3.1
- @memberjunction/sqlserver-dataprovider@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [ebf057a]
- Updated dependencies [1692c53]
  - @memberjunction/ai-agents@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/core-actions@5.3.0
  - @memberjunction/ai-core-plus@5.3.0
  - @memberjunction/ai-prompts@5.3.0
  - @memberjunction/actions@5.3.0
  - @memberjunction/core-entities-server@5.3.0
  - @memberjunction/sqlserver-dataprovider@5.3.0
  - @memberjunction/ai@5.3.0
  - @memberjunction/ai-anthropic@5.3.0
  - @memberjunction/ai-betty-bot@5.3.0
  - @memberjunction/ai-cerebras@5.3.0
  - @memberjunction/ai-groq@5.3.0
  - @memberjunction/ai-mistral@5.3.0
  - @memberjunction/ai-openai@5.3.0
  - @memberjunction/core@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core-entities-server@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/sqlserver-dataprovider@5.2.0
  - @memberjunction/ai-agents@5.2.0
  - @memberjunction/ai-core-plus@5.2.0
  - @memberjunction/ai-prompts@5.2.0
  - @memberjunction/core-actions@5.2.0
  - @memberjunction/actions@5.2.0
  - @memberjunction/ai@5.2.0
  - @memberjunction/ai-anthropic@5.2.0
  - @memberjunction/ai-betty-bot@5.2.0
  - @memberjunction/ai-cerebras@5.2.0
  - @memberjunction/ai-groq@5.2.0
  - @memberjunction/ai-mistral@5.2.0
  - @memberjunction/ai-openai@5.2.0

## 5.1.0

### Patch Changes

- @memberjunction/ai-agents@5.1.0
- @memberjunction/ai@5.1.0
- @memberjunction/ai-core-plus@5.1.0
- @memberjunction/ai-prompts@5.1.0
- @memberjunction/ai-anthropic@5.1.0
- @memberjunction/ai-betty-bot@5.1.0
- @memberjunction/ai-cerebras@5.1.0
- @memberjunction/ai-groq@5.1.0
- @memberjunction/ai-mistral@5.1.0
- @memberjunction/ai-openai@5.1.0
- @memberjunction/core-actions@5.1.0
- @memberjunction/actions@5.1.0
- @memberjunction/core@5.1.0
- @memberjunction/core-entities@5.1.0
- @memberjunction/core-entities-server@5.1.0
- @memberjunction/sqlserver-dataprovider@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/sqlserver-dataprovider@5.0.0
  - @memberjunction/ai-agents@5.0.0
  - @memberjunction/ai@5.0.0
  - @memberjunction/ai-core-plus@5.0.0
  - @memberjunction/ai-prompts@5.0.0
  - @memberjunction/ai-anthropic@5.0.0
  - @memberjunction/ai-betty-bot@5.0.0
  - @memberjunction/ai-cerebras@5.0.0
  - @memberjunction/ai-groq@5.0.0
  - @memberjunction/ai-mistral@5.0.0
  - @memberjunction/ai-openai@5.0.0
  - @memberjunction/core-actions@5.0.0
  - @memberjunction/actions@5.0.0
  - @memberjunction/core-entities-server@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ai-agents@4.4.0
  - @memberjunction/ai-core-plus@4.4.0
  - @memberjunction/ai-prompts@4.4.0
  - @memberjunction/core-actions@4.4.0
  - @memberjunction/actions@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/core-entities-server@4.4.0
  - @memberjunction/sqlserver-dataprovider@4.4.0
  - @memberjunction/ai@4.4.0
  - @memberjunction/ai-anthropic@4.4.0
  - @memberjunction/ai-betty-bot@4.4.0
  - @memberjunction/ai-cerebras@4.4.0
  - @memberjunction/ai-groq@4.4.0
  - @memberjunction/ai-mistral@4.4.0
  - @memberjunction/ai-openai@4.4.0

## 4.3.1

### Patch Changes

- 690f6e0: no migration
  - @memberjunction/ai-agents@4.3.1
  - @memberjunction/ai@4.3.1
  - @memberjunction/ai-core-plus@4.3.1
  - @memberjunction/ai-prompts@4.3.1
  - @memberjunction/ai-anthropic@4.3.1
  - @memberjunction/ai-betty-bot@4.3.1
  - @memberjunction/ai-cerebras@4.3.1
  - @memberjunction/ai-groq@4.3.1
  - @memberjunction/ai-mistral@4.3.1
  - @memberjunction/ai-openai@4.3.1
  - @memberjunction/core-actions@4.3.1
  - @memberjunction/actions@4.3.1
  - @memberjunction/core@4.3.1
  - @memberjunction/core-entities@4.3.1
  - @memberjunction/core-entities-server@4.3.1
  - @memberjunction/sqlserver-dataprovider@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [6f4d33f]
- Updated dependencies [564e1af]
  - @memberjunction/ai-agents@4.3.0
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/core-actions@4.3.0
  - @memberjunction/ai-core-plus@4.3.0
  - @memberjunction/ai-prompts@4.3.0
  - @memberjunction/actions@4.3.0
  - @memberjunction/core-entities-server@4.3.0
  - @memberjunction/sqlserver-dataprovider@4.3.0
  - @memberjunction/ai@4.3.0
  - @memberjunction/ai-anthropic@4.3.0
  - @memberjunction/ai-betty-bot@4.3.0
  - @memberjunction/ai-cerebras@4.3.0
  - @memberjunction/ai-groq@4.3.0
  - @memberjunction/ai-mistral@4.3.0
  - @memberjunction/ai-openai@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ai-agents@4.2.0
- @memberjunction/ai@4.2.0
- @memberjunction/ai-core-plus@4.2.0
- @memberjunction/ai-prompts@4.2.0
- @memberjunction/ai-anthropic@4.2.0
- @memberjunction/ai-betty-bot@4.2.0
- @memberjunction/ai-cerebras@4.2.0
- @memberjunction/ai-groq@4.2.0
- @memberjunction/ai-mistral@4.2.0
- @memberjunction/ai-openai@4.2.0
- @memberjunction/core-actions@4.2.0
- @memberjunction/actions@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/core-entities-server@4.2.0
- @memberjunction/sqlserver-dataprovider@4.2.0

## 4.1.0

### Patch Changes

- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/sqlserver-dataprovider@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/core-entities-server@4.1.0
  - @memberjunction/core-actions@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/ai-agents@4.1.0
  - @memberjunction/ai-core-plus@4.1.0
  - @memberjunction/ai-prompts@4.1.0
  - @memberjunction/actions@4.1.0
  - @memberjunction/ai@4.1.0
  - @memberjunction/ai-anthropic@4.1.0
  - @memberjunction/ai-betty-bot@4.1.0
  - @memberjunction/ai-cerebras@4.1.0
  - @memberjunction/ai-groq@4.1.0
  - @memberjunction/ai-mistral@4.1.0
  - @memberjunction/ai-openai@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [2f86270]
- Updated dependencies [65b4274]
- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/core-entities-server@4.0.0
  - @memberjunction/sqlserver-dataprovider@4.0.0
  - @memberjunction/ai-agents@4.0.0
  - @memberjunction/ai@4.0.0
  - @memberjunction/ai-core-plus@4.0.0
  - @memberjunction/ai-prompts@4.0.0
  - @memberjunction/ai-anthropic@4.0.0
  - @memberjunction/ai-betty-bot@4.0.0
  - @memberjunction/ai-cerebras@4.0.0
  - @memberjunction/ai-groq@4.0.0
  - @memberjunction/ai-mistral@4.0.0
  - @memberjunction/ai-openai@4.0.0
  - @memberjunction/core-actions@4.0.0
  - @memberjunction/actions@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0

## 3.4.0

### Patch Changes

- Updated dependencies [d596467]
- Updated dependencies [cf1df5b]
- Updated dependencies [3a71e4e]
- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/ai-prompts@3.4.0
  - @memberjunction/core-actions@3.4.0
  - @memberjunction/sqlserver-dataprovider@3.4.0
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/core-entities-server@3.4.0
  - @memberjunction/ai-agents@3.4.0
  - @memberjunction/actions@3.4.0
  - @memberjunction/ai-core-plus@3.4.0
  - @memberjunction/ai@3.4.0
  - @memberjunction/ai-anthropic@3.4.0
  - @memberjunction/ai-betty-bot@3.4.0
  - @memberjunction/ai-cerebras@3.4.0
  - @memberjunction/ai-groq@3.4.0
  - @memberjunction/ai-mistral@3.4.0
  - @memberjunction/ai-openai@3.4.0

## 3.3.0

### Patch Changes

- Updated dependencies [4bbb600]
- Updated dependencies [ca551dd]
- Updated dependencies [d844955]
  - @memberjunction/ai-agents@3.3.0
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/core-actions@3.3.0
  - @memberjunction/ai-core-plus@3.3.0
  - @memberjunction/ai-prompts@3.3.0
  - @memberjunction/actions@3.3.0
  - @memberjunction/core-entities-server@3.3.0
  - @memberjunction/sqlserver-dataprovider@3.3.0
  - @memberjunction/ai@3.3.0
  - @memberjunction/ai-anthropic@3.3.0
  - @memberjunction/ai-betty-bot@3.3.0
  - @memberjunction/ai-cerebras@3.3.0
  - @memberjunction/ai-groq@3.3.0
  - @memberjunction/ai-mistral@3.3.0
  - @memberjunction/ai-openai@3.3.0
  - @memberjunction/core@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [011c820]
- Updated dependencies [6806a6c]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ai-agents@3.2.0
  - @memberjunction/core-actions@3.2.0
  - @memberjunction/ai-core-plus@3.2.0
  - @memberjunction/ai-prompts@3.2.0
  - @memberjunction/actions@3.2.0
  - @memberjunction/core-entities-server@3.2.0
  - @memberjunction/sqlserver-dataprovider@3.2.0
  - @memberjunction/ai@3.2.0
  - @memberjunction/ai-anthropic@3.2.0
  - @memberjunction/ai-betty-bot@3.2.0
  - @memberjunction/ai-cerebras@3.2.0
  - @memberjunction/ai-groq@3.2.0
  - @memberjunction/ai-mistral@3.2.0
  - @memberjunction/ai-openai@3.2.0
  - @memberjunction/core@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ai-agents@3.1.1
- @memberjunction/ai@3.1.1
- @memberjunction/ai-core-plus@3.1.1
- @memberjunction/ai-prompts@3.1.1
- @memberjunction/ai-anthropic@3.1.1
- @memberjunction/ai-betty-bot@3.1.1
- @memberjunction/ai-cerebras@3.1.1
- @memberjunction/ai-groq@3.1.1
- @memberjunction/ai-mistral@3.1.1
- @memberjunction/ai-openai@3.1.1
- @memberjunction/core-actions@3.1.1
- @memberjunction/actions@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/core-entities@3.1.1
- @memberjunction/core-entities-server@3.1.1
- @memberjunction/sqlserver-dataprovider@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ai-agents@3.0.0
- @memberjunction/ai@3.0.0
- @memberjunction/ai-core-plus@3.0.0
- @memberjunction/ai-prompts@3.0.0
- @memberjunction/ai-anthropic@3.0.0
- @memberjunction/ai-betty-bot@3.0.0
- @memberjunction/ai-cerebras@3.0.0
- @memberjunction/ai-groq@3.0.0
- @memberjunction/ai-mistral@3.0.0
- @memberjunction/ai-openai@3.0.0
- @memberjunction/core-actions@3.0.0
- @memberjunction/actions@3.0.0
- @memberjunction/core@3.0.0
- @memberjunction/core-entities@3.0.0
- @memberjunction/core-entities-server@3.0.0
- @memberjunction/sqlserver-dataprovider@3.0.0

## 2.133.0

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ai-agents@2.133.0
  - @memberjunction/ai-core-plus@2.133.0
  - @memberjunction/ai-prompts@2.133.0
  - @memberjunction/core-actions@2.133.0
  - @memberjunction/actions@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/core-entities-server@2.133.0
  - @memberjunction/sqlserver-dataprovider@2.133.0
  - @memberjunction/ai@2.133.0
  - @memberjunction/ai-anthropic@2.133.0
  - @memberjunction/ai-betty-bot@2.133.0
  - @memberjunction/ai-cerebras@2.133.0
  - @memberjunction/ai-groq@2.133.0
  - @memberjunction/ai-mistral@2.133.0
  - @memberjunction/ai-openai@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ai-agents@2.132.0
  - @memberjunction/ai-core-plus@2.132.0
  - @memberjunction/ai-prompts@2.132.0
  - @memberjunction/core-actions@2.132.0
  - @memberjunction/actions@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/core-entities-server@2.132.0
  - @memberjunction/sqlserver-dataprovider@2.132.0
  - @memberjunction/ai@2.132.0
  - @memberjunction/ai-anthropic@2.132.0
  - @memberjunction/ai-betty-bot@2.132.0
  - @memberjunction/ai-cerebras@2.132.0
  - @memberjunction/ai-groq@2.132.0
  - @memberjunction/ai-mistral@2.132.0
  - @memberjunction/ai-openai@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [3604aa1]
- Updated dependencies [81598e3]
- Updated dependencies [d3d2926]
  - @memberjunction/core@2.131.0
  - @memberjunction/ai-agents@2.131.0
  - @memberjunction/ai-core-plus@2.131.0
  - @memberjunction/ai-prompts@2.131.0
  - @memberjunction/core-actions@2.131.0
  - @memberjunction/actions@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/core-entities-server@2.131.0
  - @memberjunction/sqlserver-dataprovider@2.131.0
  - @memberjunction/ai@2.131.0
  - @memberjunction/ai-anthropic@2.131.0
  - @memberjunction/ai-betty-bot@2.131.0
  - @memberjunction/ai-cerebras@2.131.0
  - @memberjunction/ai-groq@2.131.0
  - @memberjunction/ai-mistral@2.131.0
  - @memberjunction/ai-openai@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ai-agents@2.130.1
- @memberjunction/ai@2.130.1
- @memberjunction/ai-core-plus@2.130.1
- @memberjunction/ai-prompts@2.130.1
- @memberjunction/ai-anthropic@2.130.1
- @memberjunction/ai-betty-bot@2.130.1
- @memberjunction/ai-cerebras@2.130.1
- @memberjunction/ai-groq@2.130.1
- @memberjunction/ai-mistral@2.130.1
- @memberjunction/ai-openai@2.130.1
- @memberjunction/core-actions@2.130.1
- @memberjunction/actions@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/core-entities-server@2.130.1
- @memberjunction/sqlserver-dataprovider@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [83ae347]
- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
- Updated dependencies [f4e1f05]
  - @memberjunction/ai-agents@2.130.0
  - @memberjunction/ai@2.130.0
  - @memberjunction/ai-core-plus@2.130.0
  - @memberjunction/ai-prompts@2.130.0
  - @memberjunction/ai-anthropic@2.130.0
  - @memberjunction/ai-betty-bot@2.130.0
  - @memberjunction/ai-cerebras@2.130.0
  - @memberjunction/sqlserver-dataprovider@2.130.0
  - @memberjunction/core@2.130.0
  - @memberjunction/core-actions@2.130.0
  - @memberjunction/core-entities-server@2.130.0
  - @memberjunction/ai-groq@2.130.0
  - @memberjunction/ai-mistral@2.130.0
  - @memberjunction/ai-openai@2.130.0
  - @memberjunction/actions@2.130.0
  - @memberjunction/core-entities@2.130.0

## 2.129.0

### Patch Changes

- b684942: Fix AIAgentEntityExtended import issue
- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [573179f]
- Updated dependencies [6ce6e67]
- Updated dependencies [0fb62af]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/core@2.129.0
  - @memberjunction/sqlserver-dataprovider@2.129.0
  - @memberjunction/ai-agents@2.129.0
  - @memberjunction/ai-core-plus@2.129.0
  - @memberjunction/ai-prompts@2.129.0
  - @memberjunction/ai-anthropic@2.129.0
  - @memberjunction/ai-betty-bot@2.129.0
  - @memberjunction/ai-openai@2.129.0
  - @memberjunction/core-actions@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/core-entities-server@2.129.0
  - @memberjunction/actions@2.129.0
  - @memberjunction/ai@2.129.0
  - @memberjunction/ai-cerebras@2.129.0
  - @memberjunction/ai-groq@2.129.0
  - @memberjunction/ai-mistral@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
  - @memberjunction/core@2.128.0
  - @memberjunction/ai-prompts@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ai-agents@2.128.0
  - @memberjunction/ai-core-plus@2.128.0
  - @memberjunction/core-actions@2.128.0
  - @memberjunction/actions@2.128.0
  - @memberjunction/core-entities-server@2.128.0
  - @memberjunction/sqlserver-dataprovider@2.128.0
  - @memberjunction/ai@2.128.0
  - @memberjunction/ai-anthropic@2.128.0
  - @memberjunction/ai-betty-bot@2.128.0
  - @memberjunction/ai-cerebras@2.128.0
  - @memberjunction/ai-groq@2.128.0
  - @memberjunction/ai-mistral@2.128.0
  - @memberjunction/ai-openai@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [0e56e97]
- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/ai-agents@2.127.0
  - @memberjunction/ai-core-plus@2.127.0
  - @memberjunction/core@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/core-entities-server@2.127.0
  - @memberjunction/core-actions@2.127.0
  - @memberjunction/ai-prompts@2.127.0
  - @memberjunction/actions@2.127.0
  - @memberjunction/sqlserver-dataprovider@2.127.0
  - @memberjunction/ai@2.127.0
  - @memberjunction/ai-anthropic@2.127.0
  - @memberjunction/ai-betty-bot@2.127.0
  - @memberjunction/ai-cerebras@2.127.0
  - @memberjunction/ai-groq@2.127.0
  - @memberjunction/ai-mistral@2.127.0
  - @memberjunction/ai-openai@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ai-agents@2.126.1
- @memberjunction/ai@2.126.1
- @memberjunction/ai-core-plus@2.126.1
- @memberjunction/ai-prompts@2.126.1
- @memberjunction/ai-anthropic@2.126.1
- @memberjunction/ai-betty-bot@2.126.1
- @memberjunction/ai-cerebras@2.126.1
- @memberjunction/ai-groq@2.126.1
- @memberjunction/ai-mistral@2.126.1
- @memberjunction/ai-openai@2.126.1
- @memberjunction/core-actions@2.126.1
- @memberjunction/actions@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/core-entities-server@2.126.1
- @memberjunction/sqlserver-dataprovider@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [d424fce]
- Updated dependencies [703221e]
  - @memberjunction/ai-agents@2.126.0
  - @memberjunction/core@2.126.0
  - @memberjunction/core-actions@2.126.0
  - @memberjunction/core-entities-server@2.126.0
  - @memberjunction/ai-core-plus@2.126.0
  - @memberjunction/ai-prompts@2.126.0
  - @memberjunction/actions@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/sqlserver-dataprovider@2.126.0
  - @memberjunction/ai@2.126.0
  - @memberjunction/ai-anthropic@2.126.0
  - @memberjunction/ai-betty-bot@2.126.0
  - @memberjunction/ai-cerebras@2.126.0
  - @memberjunction/ai-groq@2.126.0
  - @memberjunction/ai-mistral@2.126.0
  - @memberjunction/ai-openai@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [bd4aa3d]
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/core-actions@2.125.0
  - @memberjunction/ai-agents@2.125.0
  - @memberjunction/ai-core-plus@2.125.0
  - @memberjunction/ai-prompts@2.125.0
  - @memberjunction/actions@2.125.0
  - @memberjunction/core-entities-server@2.125.0
  - @memberjunction/sqlserver-dataprovider@2.125.0
  - @memberjunction/ai@2.125.0
  - @memberjunction/ai-anthropic@2.125.0
  - @memberjunction/ai-betty-bot@2.125.0
  - @memberjunction/ai-cerebras@2.125.0
  - @memberjunction/ai-groq@2.125.0
  - @memberjunction/ai-mistral@2.125.0
  - @memberjunction/ai-openai@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
- Updated dependencies [4b2181d]
- Updated dependencies [cabe329]
- Updated dependencies [629cf5a]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ai-agents@2.124.0
  - @memberjunction/ai-core-plus@2.124.0
  - @memberjunction/ai-prompts@2.124.0
  - @memberjunction/core-actions@2.124.0
  - @memberjunction/actions@2.124.0
  - @memberjunction/core-entities-server@2.124.0
  - @memberjunction/sqlserver-dataprovider@2.124.0
  - @memberjunction/ai@2.124.0
  - @memberjunction/ai-anthropic@2.124.0
  - @memberjunction/ai-betty-bot@2.124.0
  - @memberjunction/ai-cerebras@2.124.0
  - @memberjunction/ai-groq@2.124.0
  - @memberjunction/ai-mistral@2.124.0
  - @memberjunction/ai-openai@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ai-agents@2.123.1
- @memberjunction/ai@2.123.1
- @memberjunction/ai-core-plus@2.123.1
- @memberjunction/ai-prompts@2.123.1
- @memberjunction/ai-anthropic@2.123.1
- @memberjunction/ai-betty-bot@2.123.1
- @memberjunction/ai-cerebras@2.123.1
- @memberjunction/ai-groq@2.123.1
- @memberjunction/ai-mistral@2.123.1
- @memberjunction/ai-openai@2.123.1
- @memberjunction/core-actions@2.123.1
- @memberjunction/actions@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/core-entities-server@2.123.1
- @memberjunction/sqlserver-dataprovider@2.123.1

## 2.123.0

### Patch Changes

- Updated dependencies [0944f59]
  - @memberjunction/ai-agents@2.123.0
  - @memberjunction/ai-core-plus@2.123.0
  - @memberjunction/core-actions@2.123.0
  - @memberjunction/ai-prompts@2.123.0
  - @memberjunction/actions@2.123.0
  - @memberjunction/core-entities-server@2.123.0
  - @memberjunction/sqlserver-dataprovider@2.123.0
  - @memberjunction/ai@2.123.0
  - @memberjunction/ai-anthropic@2.123.0
  - @memberjunction/ai-betty-bot@2.123.0
  - @memberjunction/ai-cerebras@2.123.0
  - @memberjunction/ai-groq@2.123.0
  - @memberjunction/ai-mistral@2.123.0
  - @memberjunction/ai-openai@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0

## 2.122.2

### Patch Changes

- 81f0c44: Add comprehensive dependency management system with automated detection and fixes, optimize migration validation workflow to only trigger on migration file changes
- Updated dependencies [81f0c44]
  - @memberjunction/ai-agents@2.122.2
  - @memberjunction/ai-prompts@2.122.2
  - @memberjunction/core-actions@2.122.2
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/core-entities-server@2.122.2
  - @memberjunction/sqlserver-dataprovider@2.122.2
  - @memberjunction/actions@2.122.2
  - @memberjunction/ai-core-plus@2.122.2
  - @memberjunction/ai@2.122.2
  - @memberjunction/ai-anthropic@2.122.2
  - @memberjunction/ai-betty-bot@2.122.2
  - @memberjunction/ai-cerebras@2.122.2
  - @memberjunction/ai-groq@2.122.2
  - @memberjunction/ai-mistral@2.122.2
  - @memberjunction/ai-openai@2.122.2
  - @memberjunction/core@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ai-agents@2.122.1
- @memberjunction/ai@2.122.1
- @memberjunction/ai-prompts@2.122.1
- @memberjunction/ai-anthropic@2.122.1
- @memberjunction/ai-betty-bot@2.122.1
- @memberjunction/ai-cerebras@2.122.1
- @memberjunction/ai-groq@2.122.1
- @memberjunction/ai-mistral@2.122.1
- @memberjunction/ai-openai@2.122.1
- @memberjunction/core-actions@2.122.1
- @memberjunction/actions@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/core-entities-server@2.122.1
- @memberjunction/sqlserver-dataprovider@2.122.1

## 2.122.0

### Patch Changes

- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
- Updated dependencies [6e65496]
  - @memberjunction/core@2.122.0
  - @memberjunction/core-entities-server@2.122.0
  - @memberjunction/sqlserver-dataprovider@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/ai-anthropic@2.122.0
  - @memberjunction/ai-openai@2.122.0
  - @memberjunction/ai-agents@2.122.0
  - @memberjunction/ai-prompts@2.122.0
  - @memberjunction/core-actions@2.122.0
  - @memberjunction/actions@2.122.0
  - @memberjunction/ai@2.122.0
  - @memberjunction/ai-betty-bot@2.122.0
  - @memberjunction/ai-cerebras@2.122.0
  - @memberjunction/ai-groq@2.122.0
  - @memberjunction/ai-mistral@2.122.0

## 2.121.0

### Patch Changes

- Updated dependencies [a2bef0a]
- Updated dependencies [7d5a046]
  - @memberjunction/core@2.121.0
  - @memberjunction/ai-agents@2.121.0
  - @memberjunction/ai@2.121.0
  - @memberjunction/ai-prompts@2.121.0
  - @memberjunction/core-actions@2.121.0
  - @memberjunction/actions@2.121.0
  - @memberjunction/core-entities@2.121.0
  - @memberjunction/core-entities-server@2.121.0
  - @memberjunction/sqlserver-dataprovider@2.121.0
  - @memberjunction/ai-anthropic@2.121.0
  - @memberjunction/ai-betty-bot@2.121.0
  - @memberjunction/ai-cerebras@2.121.0
  - @memberjunction/ai-groq@2.121.0
  - @memberjunction/ai-mistral@2.121.0
  - @memberjunction/ai-openai@2.121.0

## 2.120.0

### Patch Changes

- 3074b66: Add agent run auditing and debugging tools, enhance AI agent execution history with search and pagination, improve query parameter extraction and validation, and add linter validation for missing query names
- Updated dependencies [3074b66]
- Updated dependencies [60a1831]
- Updated dependencies [5dc805c]
  - @memberjunction/core@2.120.0
  - @memberjunction/ai-agents@2.120.0
  - @memberjunction/ai-prompts@2.120.0
  - @memberjunction/core-actions@2.120.0
  - @memberjunction/actions@2.120.0
  - @memberjunction/core-entities@2.120.0
  - @memberjunction/core-entities-server@2.120.0
  - @memberjunction/sqlserver-dataprovider@2.120.0
  - @memberjunction/ai@2.120.0
  - @memberjunction/ai-anthropic@2.120.0
  - @memberjunction/ai-betty-bot@2.120.0
  - @memberjunction/ai-cerebras@2.120.0
  - @memberjunction/ai-groq@2.120.0
  - @memberjunction/ai-mistral@2.120.0
  - @memberjunction/ai-openai@2.120.0

## 2.119.0

### Patch Changes

- 0a133df: Agent Conversation UI Improvement
- Updated dependencies [7dd7cca]
- Updated dependencies [62790f4]
- Updated dependencies [0a133df]
- Updated dependencies [efc6451]
  - @memberjunction/core@2.119.0
  - @memberjunction/ai-agents@2.119.0
  - @memberjunction/ai-prompts@2.119.0
  - @memberjunction/core-actions@2.119.0
  - @memberjunction/actions@2.119.0
  - @memberjunction/core-entities@2.119.0
  - @memberjunction/core-entities-server@2.119.0
  - @memberjunction/sqlserver-dataprovider@2.119.0
  - @memberjunction/ai@2.119.0
  - @memberjunction/ai-anthropic@2.119.0
  - @memberjunction/ai-betty-bot@2.119.0
  - @memberjunction/ai-cerebras@2.119.0
  - @memberjunction/ai-groq@2.119.0
  - @memberjunction/ai-mistral@2.119.0
  - @memberjunction/ai-openai@2.119.0

## 2.118.0

### Patch Changes

- Updated dependencies [a2901ff]
- Updated dependencies [264c57a]
- Updated dependencies [a49a7a8]
- Updated dependencies [096ece6]
- Updated dependencies [7dcfd9c]
- Updated dependencies [78721d8]
  - @memberjunction/ai-agents@2.118.0
  - @memberjunction/ai-betty-bot@2.118.0
  - @memberjunction/core-entities@2.118.0
  - @memberjunction/core-entities-server@2.118.0
  - @memberjunction/core@2.118.0
  - @memberjunction/core-actions@2.118.0
  - @memberjunction/ai-prompts@2.118.0
  - @memberjunction/actions@2.118.0
  - @memberjunction/sqlserver-dataprovider@2.118.0
  - @memberjunction/ai@2.118.0
  - @memberjunction/ai-anthropic@2.118.0
  - @memberjunction/ai-cerebras@2.118.0
  - @memberjunction/ai-groq@2.118.0
  - @memberjunction/ai-mistral@2.118.0
  - @memberjunction/ai-openai@2.118.0

## 2.117.0

### Patch Changes

- Updated dependencies [36db9d9]
- Updated dependencies [8c092ec]
  - @memberjunction/ai-agents@2.117.0
  - @memberjunction/core@2.117.0
  - @memberjunction/core-actions@2.117.0
  - @memberjunction/ai-prompts@2.117.0
  - @memberjunction/actions@2.117.0
  - @memberjunction/core-entities@2.117.0
  - @memberjunction/core-entities-server@2.117.0
  - @memberjunction/sqlserver-dataprovider@2.117.0
  - @memberjunction/ai@2.117.0
  - @memberjunction/ai-anthropic@2.117.0
  - @memberjunction/ai-betty-bot@2.117.0
  - @memberjunction/ai-cerebras@2.117.0
  - @memberjunction/ai-groq@2.117.0
  - @memberjunction/ai-mistral@2.117.0
  - @memberjunction/ai-openai@2.117.0

## 2.116.0

### Patch Changes

- Updated dependencies [81bb7a4]
  - @memberjunction/core@2.116.0
  - @memberjunction/ai-agents@2.116.0
  - @memberjunction/ai-prompts@2.116.0
  - @memberjunction/core-actions@2.116.0
  - @memberjunction/actions@2.116.0
  - @memberjunction/core-entities@2.116.0
  - @memberjunction/core-entities-server@2.116.0
  - @memberjunction/sqlserver-dataprovider@2.116.0
  - @memberjunction/ai@2.116.0
  - @memberjunction/ai-anthropic@2.116.0
  - @memberjunction/ai-betty-bot@2.116.0
  - @memberjunction/ai-cerebras@2.116.0
  - @memberjunction/ai-groq@2.116.0
  - @memberjunction/ai-mistral@2.116.0
  - @memberjunction/ai-openai@2.116.0

## 2.115.0

### Patch Changes

- Updated dependencies [6378103]
- Updated dependencies [c29e21b]
- Updated dependencies [2e0fe8b]
  - @memberjunction/ai-agents@2.115.0
  - @memberjunction/core-actions@2.115.0
  - @memberjunction/ai-prompts@2.115.0
  - @memberjunction/actions@2.115.0
  - @memberjunction/core-entities-server@2.115.0
  - @memberjunction/sqlserver-dataprovider@2.115.0
  - @memberjunction/ai@2.115.0
  - @memberjunction/ai-anthropic@2.115.0
  - @memberjunction/ai-betty-bot@2.115.0
  - @memberjunction/ai-cerebras@2.115.0
  - @memberjunction/ai-groq@2.115.0
  - @memberjunction/ai-mistral@2.115.0
  - @memberjunction/ai-openai@2.115.0
  - @memberjunction/core@2.115.0
  - @memberjunction/core-entities@2.115.0

## 2.114.0

### Patch Changes

- Updated dependencies [3e2fe1d]
- Updated dependencies [683eaeb]
- Updated dependencies [7f46575]
- Updated dependencies [9af02f0]
  - @memberjunction/core-actions@2.114.0
  - @memberjunction/ai-agents@2.114.0
  - @memberjunction/ai@2.114.0
  - @memberjunction/ai-prompts@2.114.0
  - @memberjunction/ai-anthropic@2.114.0
  - @memberjunction/ai-betty-bot@2.114.0
  - @memberjunction/ai-cerebras@2.114.0
  - @memberjunction/ai-groq@2.114.0
  - @memberjunction/ai-mistral@2.114.0
  - @memberjunction/ai-openai@2.114.0
  - @memberjunction/actions@2.114.0
  - @memberjunction/core@2.114.0
  - @memberjunction/core-entities@2.114.0
  - @memberjunction/core-entities-server@2.114.0
  - @memberjunction/sqlserver-dataprovider@2.114.0

## 2.113.2

### Patch Changes

- Updated dependencies [61d1df4]
  - @memberjunction/core@2.113.2
  - @memberjunction/ai-agents@2.113.2
  - @memberjunction/ai-prompts@2.113.2
  - @memberjunction/core-actions@2.113.2
  - @memberjunction/actions@2.113.2
  - @memberjunction/core-entities@2.113.2
  - @memberjunction/core-entities-server@2.113.2
  - @memberjunction/sqlserver-dataprovider@2.113.2
  - @memberjunction/ai@2.113.2
  - @memberjunction/ai-anthropic@2.113.2
  - @memberjunction/ai-betty-bot@2.113.2
  - @memberjunction/ai-cerebras@2.113.2
  - @memberjunction/ai-groq@2.113.2
  - @memberjunction/ai-mistral@2.113.2
  - @memberjunction/ai-openai@2.113.2

## 2.112.0

### Patch Changes

- Updated dependencies [2ac2120]
- Updated dependencies [e237ca9]
- Updated dependencies [ed74bb8]
- Updated dependencies [621960a]
  - @memberjunction/ai-agents@2.112.0
  - @memberjunction/core-actions@2.112.0
  - @memberjunction/sqlserver-dataprovider@2.112.0
  - @memberjunction/core-entities-server@2.112.0
  - @memberjunction/ai-prompts@2.112.0
  - @memberjunction/actions@2.112.0
  - @memberjunction/ai@2.112.0
  - @memberjunction/ai-anthropic@2.112.0
  - @memberjunction/ai-betty-bot@2.112.0
  - @memberjunction/ai-cerebras@2.112.0
  - @memberjunction/ai-groq@2.112.0
  - @memberjunction/ai-mistral@2.112.0
  - @memberjunction/ai-openai@2.112.0
  - @memberjunction/core@2.112.0
  - @memberjunction/core-entities@2.112.0

## 2.110.1

### Patch Changes

- Updated dependencies [47733e0]
  - @memberjunction/core-actions@2.110.1
  - @memberjunction/ai-agents@2.110.1
  - @memberjunction/ai@2.110.1
  - @memberjunction/ai-prompts@2.110.1
  - @memberjunction/ai-anthropic@2.110.1
  - @memberjunction/ai-betty-bot@2.110.1
  - @memberjunction/ai-cerebras@2.110.1
  - @memberjunction/ai-groq@2.110.1
  - @memberjunction/ai-mistral@2.110.1
  - @memberjunction/ai-openai@2.110.1
  - @memberjunction/actions@2.110.1
  - @memberjunction/core@2.110.1
  - @memberjunction/core-entities@2.110.1
  - @memberjunction/core-entities-server@2.110.1
  - @memberjunction/sqlserver-dataprovider@2.110.1

## 2.110.0

### Patch Changes

- Updated dependencies [02d72ff]
- Updated dependencies [d2d7ab9]
- Updated dependencies [c8b9aca]
- Updated dependencies [8f1384a]
  - @memberjunction/core-entities@2.110.0
  - @memberjunction/sqlserver-dataprovider@2.110.0
  - @memberjunction/core-entities-server@2.110.0
  - @memberjunction/core-actions@2.110.0
  - @memberjunction/ai-agents@2.110.0
  - @memberjunction/ai-prompts@2.110.0
  - @memberjunction/actions@2.110.0
  - @memberjunction/ai@2.110.0
  - @memberjunction/ai-anthropic@2.110.0
  - @memberjunction/ai-betty-bot@2.110.0
  - @memberjunction/ai-cerebras@2.110.0
  - @memberjunction/ai-groq@2.110.0
  - @memberjunction/ai-mistral@2.110.0
  - @memberjunction/ai-openai@2.110.0
  - @memberjunction/core@2.110.0

## 2.109.0

### Patch Changes

- Updated dependencies [6e45c17]
- Updated dependencies [e2a6338]
- Updated dependencies [a38989b]
  - @memberjunction/core-entities@2.109.0
  - @memberjunction/ai-agents@2.109.0
  - @memberjunction/core-actions@2.109.0
  - @memberjunction/ai-prompts@2.109.0
  - @memberjunction/actions@2.109.0
  - @memberjunction/core-entities-server@2.109.0
  - @memberjunction/sqlserver-dataprovider@2.109.0
  - @memberjunction/ai@2.109.0
  - @memberjunction/ai-anthropic@2.109.0
  - @memberjunction/ai-betty-bot@2.109.0
  - @memberjunction/ai-cerebras@2.109.0
  - @memberjunction/ai-groq@2.109.0
  - @memberjunction/ai-mistral@2.109.0
  - @memberjunction/ai-openai@2.109.0
  - @memberjunction/core@2.109.0

## 2.108.0

### Patch Changes

- Updated dependencies [5d51137]
- Updated dependencies [687e2ae]
- Updated dependencies [30ec87a]
- Updated dependencies [d205a6c]
- Updated dependencies [4a7e34c]
- Updated dependencies [c8983c6]
- Updated dependencies [656d86c]
  - @memberjunction/core-actions@2.108.0
  - @memberjunction/ai-agents@2.108.0
  - @memberjunction/ai@2.108.0
  - @memberjunction/actions@2.108.0
  - @memberjunction/core-entities@2.108.0
  - @memberjunction/ai-prompts@2.108.0
  - @memberjunction/core-entities-server@2.108.0
  - @memberjunction/sqlserver-dataprovider@2.108.0
  - @memberjunction/ai-anthropic@2.108.0
  - @memberjunction/ai-betty-bot@2.108.0
  - @memberjunction/ai-cerebras@2.108.0
  - @memberjunction/ai-groq@2.108.0
  - @memberjunction/ai-mistral@2.108.0
  - @memberjunction/ai-openai@2.108.0
  - @memberjunction/core@2.108.0

## 2.107.0

### Patch Changes

- Updated dependencies [0dd1d04]
- Updated dependencies [af67760]
  - @memberjunction/core-actions@2.107.0
  - @memberjunction/ai-agents@2.107.0
  - @memberjunction/ai@2.107.0
  - @memberjunction/ai-prompts@2.107.0
  - @memberjunction/ai-anthropic@2.107.0
  - @memberjunction/ai-betty-bot@2.107.0
  - @memberjunction/ai-cerebras@2.107.0
  - @memberjunction/ai-groq@2.107.0
  - @memberjunction/ai-mistral@2.107.0
  - @memberjunction/ai-openai@2.107.0
  - @memberjunction/actions@2.107.0
  - @memberjunction/core@2.107.0
  - @memberjunction/core-entities@2.107.0
  - @memberjunction/core-entities-server@2.107.0
  - @memberjunction/sqlserver-dataprovider@2.107.0

## 2.106.0

### Patch Changes

- @memberjunction/core-actions@2.106.0
- @memberjunction/ai-agents@2.106.0
- @memberjunction/ai@2.106.0
- @memberjunction/ai-prompts@2.106.0
- @memberjunction/ai-anthropic@2.106.0
- @memberjunction/ai-betty-bot@2.106.0
- @memberjunction/ai-cerebras@2.106.0
- @memberjunction/ai-groq@2.106.0
- @memberjunction/ai-mistral@2.106.0
- @memberjunction/ai-openai@2.106.0
- @memberjunction/actions@2.106.0
- @memberjunction/core@2.106.0
- @memberjunction/core-entities@2.106.0
- @memberjunction/core-entities-server@2.106.0
- @memberjunction/sqlserver-dataprovider@2.106.0

## 2.105.0

### Patch Changes

- Updated dependencies [4807f35]
- Updated dependencies [d66070e]
- Updated dependencies [9b67e0c]
  - @memberjunction/core-entities@2.105.0
  - @memberjunction/ai-agents@2.105.0
  - @memberjunction/ai@2.105.0
  - @memberjunction/ai-prompts@2.105.0
  - @memberjunction/core-entities-server@2.105.0
  - @memberjunction/sqlserver-dataprovider@2.105.0
  - @memberjunction/core-actions@2.105.0
  - @memberjunction/actions@2.105.0
  - @memberjunction/ai-anthropic@2.105.0
  - @memberjunction/ai-betty-bot@2.105.0
  - @memberjunction/ai-cerebras@2.105.0
  - @memberjunction/ai-groq@2.105.0
  - @memberjunction/ai-mistral@2.105.0
  - @memberjunction/ai-openai@2.105.0
  - @memberjunction/core@2.105.0

## 2.104.0

### Patch Changes

- Updated dependencies [aafa827]
- Updated dependencies [4567af3]
- Updated dependencies [9ad6353]
- Updated dependencies [8f2a4fa]
- Updated dependencies [6e7f14a]
- Updated dependencies [3f71ef4]
- Updated dependencies [e6df147]
  - @memberjunction/ai-prompts@2.104.0
  - @memberjunction/ai-anthropic@2.104.0
  - @memberjunction/ai-openai@2.104.0
  - @memberjunction/core-entities-server@2.104.0
  - @memberjunction/core-entities@2.104.0
  - @memberjunction/core-actions@2.104.0
  - @memberjunction/sqlserver-dataprovider@2.104.0
  - @memberjunction/ai-agents@2.104.0
  - @memberjunction/actions@2.104.0
  - @memberjunction/ai@2.104.0
  - @memberjunction/ai-betty-bot@2.104.0
  - @memberjunction/ai-cerebras@2.104.0
  - @memberjunction/ai-groq@2.104.0
  - @memberjunction/ai-mistral@2.104.0
  - @memberjunction/core@2.104.0

## 2.103.0

### Patch Changes

- addf572: Bump all packages to 2.101.0
- Updated dependencies [bd75336]
- Updated dependencies [addf572]
- Updated dependencies [3ba01de]
- Updated dependencies [a38eec3]
  - @memberjunction/core@2.103.0
  - @memberjunction/ai-anthropic@2.103.0
  - @memberjunction/ai-betty-bot@2.103.0
  - @memberjunction/ai-cerebras@2.103.0
  - @memberjunction/sqlserver-dataprovider@2.103.0
  - @memberjunction/ai-mistral@2.103.0
  - @memberjunction/core-entities-server@2.103.0
  - @memberjunction/ai-openai@2.103.0
  - @memberjunction/core-actions@2.103.0
  - @memberjunction/ai-groq@2.103.0
  - @memberjunction/actions@2.103.0
  - @memberjunction/core-entities@2.103.0
  - @memberjunction/ai-prompts@2.103.0
  - @memberjunction/ai-agents@2.103.0
  - @memberjunction/ai@2.103.0

## 2.100.3

### Patch Changes

- @memberjunction/core-entities@2.100.3
- @memberjunction/ai-agents@2.100.3
- @memberjunction/ai-prompts@2.100.3
- @memberjunction/core-actions@2.100.3
- @memberjunction/actions@2.100.3
- @memberjunction/core-entities-server@2.100.3
- @memberjunction/sqlserver-dataprovider@2.100.3
- @memberjunction/ai@2.100.3
- @memberjunction/ai-anthropic@2.100.3
- @memberjunction/ai-betty-bot@2.100.3
- @memberjunction/ai-cerebras@2.100.3
- @memberjunction/ai-groq@2.100.3
- @memberjunction/ai-mistral@2.100.3
- @memberjunction/ai-openai@2.100.3
- @memberjunction/core@2.100.3

## 2.100.2

### Patch Changes

- @memberjunction/ai-agents@2.100.2
- @memberjunction/ai@2.100.2
- @memberjunction/ai-prompts@2.100.2
- @memberjunction/ai-anthropic@2.100.2
- @memberjunction/ai-betty-bot@2.100.2
- @memberjunction/ai-cerebras@2.100.2
- @memberjunction/ai-groq@2.100.2
- @memberjunction/ai-mistral@2.100.2
- @memberjunction/ai-openai@2.100.2
- @memberjunction/core-actions@2.100.2
- @memberjunction/actions@2.100.2
- @memberjunction/core@2.100.2
- @memberjunction/core-entities@2.100.2
- @memberjunction/core-entities-server@2.100.2
- @memberjunction/sqlserver-dataprovider@2.100.2

## 2.100.1

### Patch Changes

- @memberjunction/ai-agents@2.100.1
- @memberjunction/ai@2.100.1
- @memberjunction/ai-prompts@2.100.1
- @memberjunction/ai-anthropic@2.100.1
- @memberjunction/ai-betty-bot@2.100.1
- @memberjunction/ai-cerebras@2.100.1
- @memberjunction/ai-groq@2.100.1
- @memberjunction/ai-mistral@2.100.1
- @memberjunction/ai-openai@2.100.1
- @memberjunction/core-actions@2.100.1
- @memberjunction/actions@2.100.1
- @memberjunction/core@2.100.1
- @memberjunction/core-entities@2.100.1
- @memberjunction/core-entities-server@2.100.1
- @memberjunction/sqlserver-dataprovider@2.100.1

## 2.100.0

### Patch Changes

- Updated dependencies [5f76e3a]
- Updated dependencies [ffc2c1a]
  - @memberjunction/core@2.100.0
  - @memberjunction/core-entities@2.100.0
  - @memberjunction/ai-agents@2.100.0
  - @memberjunction/ai-prompts@2.100.0
  - @memberjunction/core-actions@2.100.0
  - @memberjunction/actions@2.100.0
  - @memberjunction/core-entities-server@2.100.0
  - @memberjunction/sqlserver-dataprovider@2.100.0
  - @memberjunction/ai@2.100.0
  - @memberjunction/ai-anthropic@2.100.0
  - @memberjunction/ai-betty-bot@2.100.0
  - @memberjunction/ai-cerebras@2.100.0
  - @memberjunction/ai-groq@2.100.0
  - @memberjunction/ai-mistral@2.100.0
  - @memberjunction/ai-openai@2.100.0

## 2.99.0

### Patch Changes

- Updated dependencies [eb7677d]
- Updated dependencies [830815e]
- Updated dependencies [8bbb0a9]
  - @memberjunction/core-entities@2.99.0
  - @memberjunction/ai-agents@2.99.0
  - @memberjunction/core@2.99.0
  - @memberjunction/ai-prompts@2.99.0
  - @memberjunction/core-actions@2.99.0
  - @memberjunction/actions@2.99.0
  - @memberjunction/core-entities-server@2.99.0
  - @memberjunction/sqlserver-dataprovider@2.99.0
  - @memberjunction/ai@2.99.0
  - @memberjunction/ai-anthropic@2.99.0
  - @memberjunction/ai-betty-bot@2.99.0
  - @memberjunction/ai-cerebras@2.99.0
  - @memberjunction/ai-groq@2.99.0
  - @memberjunction/ai-mistral@2.99.0
  - @memberjunction/ai-openai@2.99.0

## 2.98.0

### Patch Changes

- @memberjunction/ai-agents@2.98.0
- @memberjunction/ai@2.98.0
- @memberjunction/ai-prompts@2.98.0
- @memberjunction/ai-anthropic@2.98.0
- @memberjunction/ai-betty-bot@2.98.0
- @memberjunction/ai-cerebras@2.98.0
- @memberjunction/ai-groq@2.98.0
- @memberjunction/ai-mistral@2.98.0
- @memberjunction/ai-openai@2.98.0
- @memberjunction/core-actions@2.98.0
- @memberjunction/actions@2.98.0
- @memberjunction/core@2.98.0
- @memberjunction/core-entities@2.98.0
- @memberjunction/core-entities-server@2.98.0
- @memberjunction/sqlserver-dataprovider@2.98.0

## 2.97.0

### Patch Changes

- Updated dependencies [dc497d5]
  - @memberjunction/ai-agents@2.97.0
  - @memberjunction/core-entities@2.97.0
  - @memberjunction/ai-prompts@2.97.0
  - @memberjunction/core-actions@2.97.0
  - @memberjunction/actions@2.97.0
  - @memberjunction/core-entities-server@2.97.0
  - @memberjunction/sqlserver-dataprovider@2.97.0
  - @memberjunction/ai@2.97.0
  - @memberjunction/ai-anthropic@2.97.0
  - @memberjunction/ai-betty-bot@2.97.0
  - @memberjunction/ai-cerebras@2.97.0
  - @memberjunction/ai-groq@2.97.0
  - @memberjunction/ai-mistral@2.97.0
  - @memberjunction/ai-openai@2.97.0
  - @memberjunction/core@2.97.0

## 2.96.0

### Patch Changes

- Updated dependencies [01dcfde]
- Updated dependencies [8f34e55]
  - @memberjunction/core@2.96.0
  - @memberjunction/ai-prompts@2.96.0
  - @memberjunction/ai-agents@2.96.0
  - @memberjunction/core-actions@2.96.0
  - @memberjunction/actions@2.96.0
  - @memberjunction/core-entities@2.96.0
  - @memberjunction/core-entities-server@2.96.0
  - @memberjunction/sqlserver-dataprovider@2.96.0
  - @memberjunction/ai@2.96.0
  - @memberjunction/ai-anthropic@2.96.0
  - @memberjunction/ai-betty-bot@2.96.0
  - @memberjunction/ai-cerebras@2.96.0
  - @memberjunction/ai-groq@2.96.0
  - @memberjunction/ai-mistral@2.96.0
  - @memberjunction/ai-openai@2.96.0

## 2.95.0

### Patch Changes

- Updated dependencies [a54c014]
  - @memberjunction/core@2.95.0
  - @memberjunction/ai-agents@2.95.0
  - @memberjunction/ai-prompts@2.95.0
  - @memberjunction/core-actions@2.95.0
  - @memberjunction/actions@2.95.0
  - @memberjunction/core-entities@2.95.0
  - @memberjunction/core-entities-server@2.95.0
  - @memberjunction/sqlserver-dataprovider@2.95.0
  - @memberjunction/ai@2.95.0
  - @memberjunction/ai-anthropic@2.95.0
  - @memberjunction/ai-betty-bot@2.95.0
  - @memberjunction/ai-cerebras@2.95.0
  - @memberjunction/ai-groq@2.95.0
  - @memberjunction/ai-mistral@2.95.0
  - @memberjunction/ai-openai@2.95.0

## 2.94.0

### Patch Changes

- @memberjunction/core-entities@2.94.0
- @memberjunction/ai-agents@2.94.0
- @memberjunction/ai-prompts@2.94.0
- @memberjunction/core-actions@2.94.0
- @memberjunction/actions@2.94.0
- @memberjunction/core-entities-server@2.94.0
- @memberjunction/sqlserver-dataprovider@2.94.0
- @memberjunction/ai@2.94.0
- @memberjunction/ai-anthropic@2.94.0
- @memberjunction/ai-betty-bot@2.94.0
- @memberjunction/ai-cerebras@2.94.0
- @memberjunction/ai-groq@2.94.0
- @memberjunction/ai-mistral@2.94.0
- @memberjunction/ai-openai@2.94.0
- @memberjunction/core@2.94.0

## 2.93.0

### Patch Changes

- Updated dependencies [f8757aa]
- Updated dependencies [103e4a9]
- Updated dependencies [7f465b5]
  - @memberjunction/core@2.93.0
  - @memberjunction/sqlserver-dataprovider@2.93.0
  - @memberjunction/core-entities@2.93.0
  - @memberjunction/ai-agents@2.93.0
  - @memberjunction/ai-prompts@2.93.0
  - @memberjunction/core-actions@2.93.0
  - @memberjunction/actions@2.93.0
  - @memberjunction/core-entities-server@2.93.0
  - @memberjunction/ai@2.93.0
  - @memberjunction/ai-anthropic@2.93.0
  - @memberjunction/ai-betty-bot@2.93.0
  - @memberjunction/ai-cerebras@2.93.0
  - @memberjunction/ai-groq@2.93.0
  - @memberjunction/ai-mistral@2.93.0
  - @memberjunction/ai-openai@2.93.0

## 2.92.0

### Patch Changes

- Updated dependencies [8fb03df]
- Updated dependencies [5817bac]
  - @memberjunction/core@2.92.0
  - @memberjunction/sqlserver-dataprovider@2.92.0
  - @memberjunction/core-entities@2.92.0
  - @memberjunction/core-entities-server@2.92.0
  - @memberjunction/ai-agents@2.92.0
  - @memberjunction/ai-prompts@2.92.0
  - @memberjunction/core-actions@2.92.0
  - @memberjunction/actions@2.92.0
  - @memberjunction/ai@2.92.0
  - @memberjunction/ai-anthropic@2.92.0
  - @memberjunction/ai-betty-bot@2.92.0
  - @memberjunction/ai-cerebras@2.92.0
  - @memberjunction/ai-groq@2.92.0
  - @memberjunction/ai-mistral@2.92.0
  - @memberjunction/ai-openai@2.92.0

## 2.91.0

### Patch Changes

- Updated dependencies [f703033]
- Updated dependencies [6476d74]
  - @memberjunction/core@2.91.0
  - @memberjunction/core-entities@2.91.0
  - @memberjunction/core-entities-server@2.91.0
  - @memberjunction/ai-agents@2.91.0
  - @memberjunction/ai-prompts@2.91.0
  - @memberjunction/core-actions@2.91.0
  - @memberjunction/actions@2.91.0
  - @memberjunction/sqlserver-dataprovider@2.91.0
  - @memberjunction/ai@2.91.0
  - @memberjunction/ai-anthropic@2.91.0
  - @memberjunction/ai-betty-bot@2.91.0
  - @memberjunction/ai-cerebras@2.91.0
  - @memberjunction/ai-groq@2.91.0
  - @memberjunction/ai-mistral@2.91.0
  - @memberjunction/ai-openai@2.91.0

## 2.90.0

### Patch Changes

- Updated dependencies [146ebcc]
- Updated dependencies [d5d26d7]
- Updated dependencies [1e7eb76]
  - @memberjunction/core@2.90.0
  - @memberjunction/core-entities@2.90.0
  - @memberjunction/core-entities-server@2.90.0
  - @memberjunction/ai-agents@2.90.0
  - @memberjunction/ai-prompts@2.90.0
  - @memberjunction/actions@2.90.0
  - @memberjunction/sqlserver-dataprovider@2.90.0
  - @memberjunction/core-actions@2.90.0
  - @memberjunction/ai@2.90.0
  - @memberjunction/ai-anthropic@2.90.0
  - @memberjunction/ai-betty-bot@2.90.0
  - @memberjunction/ai-cerebras@2.90.0
  - @memberjunction/ai-groq@2.90.0
  - @memberjunction/ai-mistral@2.90.0
  - @memberjunction/ai-openai@2.90.0

## 2.89.0

### Patch Changes

- Updated dependencies [d1911ed]
- Updated dependencies [34d456e]
  - @memberjunction/core-entities@2.89.0
  - @memberjunction/sqlserver-dataprovider@2.89.0
  - @memberjunction/ai-agents@2.89.0
  - @memberjunction/ai-prompts@2.89.0
  - @memberjunction/core-actions@2.89.0
  - @memberjunction/actions@2.89.0
  - @memberjunction/core-entities-server@2.89.0
  - @memberjunction/ai@2.89.0
  - @memberjunction/ai-anthropic@2.89.0
  - @memberjunction/ai-betty-bot@2.89.0
  - @memberjunction/ai-cerebras@2.89.0
  - @memberjunction/ai-groq@2.89.0
  - @memberjunction/ai-mistral@2.89.0
  - @memberjunction/ai-openai@2.89.0
  - @memberjunction/core@2.89.0

## 2.88.0

### Patch Changes

- Updated dependencies [56257ed]
- Updated dependencies [df4031f]
  - @memberjunction/sqlserver-dataprovider@2.88.0
  - @memberjunction/core-entities@2.88.0
  - @memberjunction/core-entities-server@2.88.0
  - @memberjunction/ai-agents@2.88.0
  - @memberjunction/ai-prompts@2.88.0
  - @memberjunction/core-actions@2.88.0
  - @memberjunction/actions@2.88.0
  - @memberjunction/ai@2.88.0
  - @memberjunction/ai-anthropic@2.88.0
  - @memberjunction/ai-betty-bot@2.88.0
  - @memberjunction/ai-cerebras@2.88.0
  - @memberjunction/ai-groq@2.88.0
  - @memberjunction/ai-mistral@2.88.0
  - @memberjunction/ai-openai@2.88.0
  - @memberjunction/core@2.88.0

## 2.87.0

### Patch Changes

- Updated dependencies [58a00df]
  - @memberjunction/core@2.87.0
  - @memberjunction/ai-agents@2.87.0
  - @memberjunction/ai-prompts@2.87.0
  - @memberjunction/core-actions@2.87.0
  - @memberjunction/actions@2.87.0
  - @memberjunction/core-entities@2.87.0
  - @memberjunction/core-entities-server@2.87.0
  - @memberjunction/sqlserver-dataprovider@2.87.0
  - @memberjunction/ai@2.87.0
  - @memberjunction/ai-anthropic@2.87.0
  - @memberjunction/ai-betty-bot@2.87.0
  - @memberjunction/ai-cerebras@2.87.0
  - @memberjunction/ai-groq@2.87.0
  - @memberjunction/ai-mistral@2.87.0
  - @memberjunction/ai-openai@2.87.0

## 2.86.0

### Patch Changes

- Updated dependencies [7dd2409]
  - @memberjunction/core-entities@2.86.0
  - @memberjunction/core-entities-server@2.86.0
  - @memberjunction/ai-agents@2.86.0
  - @memberjunction/ai-prompts@2.86.0
  - @memberjunction/core-actions@2.86.0
  - @memberjunction/actions@2.86.0
  - @memberjunction/sqlserver-dataprovider@2.86.0
  - @memberjunction/ai@2.86.0
  - @memberjunction/ai-anthropic@2.86.0
  - @memberjunction/ai-betty-bot@2.86.0
  - @memberjunction/ai-cerebras@2.86.0
  - @memberjunction/ai-groq@2.86.0
  - @memberjunction/ai-mistral@2.86.0
  - @memberjunction/ai-openai@2.86.0
  - @memberjunction/core@2.86.0

## 2.85.0

### Patch Changes

- Updated dependencies [a96c1a7]
- Updated dependencies [747455a]
  - @memberjunction/ai@2.85.0
  - @memberjunction/core-entities@2.85.0
  - @memberjunction/ai-agents@2.85.0
  - @memberjunction/ai-prompts@2.85.0
  - @memberjunction/ai-anthropic@2.85.0
  - @memberjunction/ai-betty-bot@2.85.0
  - @memberjunction/ai-cerebras@2.85.0
  - @memberjunction/ai-groq@2.85.0
  - @memberjunction/ai-mistral@2.85.0
  - @memberjunction/ai-openai@2.85.0
  - @memberjunction/actions@2.85.0
  - @memberjunction/sqlserver-dataprovider@2.85.0
  - @memberjunction/core-actions@2.85.0
  - @memberjunction/core-entities-server@2.85.0
  - @memberjunction/core@2.85.0

## 2.84.0

### Patch Changes

- Updated dependencies [75badca]
- Updated dependencies [0b9d691]
- Updated dependencies [25e3697]
  - @memberjunction/ai-openai@2.84.0
  - @memberjunction/core@2.84.0
  - @memberjunction/sqlserver-dataprovider@2.84.0
  - @memberjunction/ai-agents@2.84.0
  - @memberjunction/ai-prompts@2.84.0
  - @memberjunction/core-actions@2.84.0
  - @memberjunction/actions@2.84.0
  - @memberjunction/core-entities@2.84.0
  - @memberjunction/core-entities-server@2.84.0
  - @memberjunction/ai@2.84.0
  - @memberjunction/ai-anthropic@2.84.0
  - @memberjunction/ai-betty-bot@2.84.0
  - @memberjunction/ai-cerebras@2.84.0
  - @memberjunction/ai-groq@2.84.0
  - @memberjunction/ai-mistral@2.84.0

## 2.83.0

### Patch Changes

- Updated dependencies [e2e0415]
- Updated dependencies [1dc69bf]
- Updated dependencies [1eebeda]
  - @memberjunction/core@2.83.0
  - @memberjunction/ai-agents@2.83.0
  - @memberjunction/ai-groq@2.83.0
  - @memberjunction/ai-prompts@2.83.0
  - @memberjunction/core-actions@2.83.0
  - @memberjunction/actions@2.83.0
  - @memberjunction/core-entities@2.83.0
  - @memberjunction/core-entities-server@2.83.0
  - @memberjunction/sqlserver-dataprovider@2.83.0
  - @memberjunction/ai@2.83.0
  - @memberjunction/ai-anthropic@2.83.0
  - @memberjunction/ai-betty-bot@2.83.0
  - @memberjunction/ai-cerebras@2.83.0
  - @memberjunction/ai-mistral@2.83.0
  - @memberjunction/ai-openai@2.83.0

## 2.82.0

### Patch Changes

- Updated dependencies [2186d7b]
- Updated dependencies [975e8d1]
  - @memberjunction/core-entities@2.82.0
  - @memberjunction/ai-agents@2.82.0
  - @memberjunction/ai-prompts@2.82.0
  - @memberjunction/core-entities-server@2.82.0
  - @memberjunction/core-actions@2.82.0
  - @memberjunction/actions@2.82.0
  - @memberjunction/sqlserver-dataprovider@2.82.0
  - @memberjunction/ai@2.82.0
  - @memberjunction/ai-anthropic@2.82.0
  - @memberjunction/ai-betty-bot@2.82.0
  - @memberjunction/ai-cerebras@2.82.0
  - @memberjunction/ai-groq@2.82.0
  - @memberjunction/ai-mistral@2.82.0
  - @memberjunction/ai-openai@2.82.0
  - @memberjunction/core@2.82.0

## 2.81.0

### Patch Changes

- Updated dependencies [42a6954]
- Updated dependencies [6d2d478]
- Updated dependencies [e623f99]
- Updated dependencies [971c5d4]
  - @memberjunction/ai-agents@2.81.0
  - @memberjunction/core-actions@2.81.0
  - @memberjunction/core@2.81.0
  - @memberjunction/core-entities@2.81.0
  - @memberjunction/core-entities-server@2.81.0
  - @memberjunction/sqlserver-dataprovider@2.81.0
  - @memberjunction/ai-prompts@2.81.0
  - @memberjunction/actions@2.81.0
  - @memberjunction/ai@2.81.0
  - @memberjunction/ai-anthropic@2.81.0
  - @memberjunction/ai-betty-bot@2.81.0
  - @memberjunction/ai-cerebras@2.81.0
  - @memberjunction/ai-groq@2.81.0
  - @memberjunction/ai-mistral@2.81.0
  - @memberjunction/ai-openai@2.81.0

## 2.80.1

### Patch Changes

- @memberjunction/ai-agents@2.80.1
- @memberjunction/ai@2.80.1
- @memberjunction/ai-prompts@2.80.1
- @memberjunction/ai-anthropic@2.80.1
- @memberjunction/ai-betty-bot@2.80.1
- @memberjunction/ai-cerebras@2.80.1
- @memberjunction/ai-groq@2.80.1
- @memberjunction/ai-mistral@2.80.1
- @memberjunction/ai-openai@2.80.1
- @memberjunction/core-actions@2.80.1
- @memberjunction/actions@2.80.1
- @memberjunction/core@2.80.1
- @memberjunction/core-entities@2.80.1
- @memberjunction/core-entities-server@2.80.1
- @memberjunction/sqlserver-dataprovider@2.80.1

## 2.80.0

### Patch Changes

- Updated dependencies [3073dc3]
- Updated dependencies [7c5f844]
- Updated dependencies [d03dfae]
  - @memberjunction/core-entities-server@2.80.0
  - @memberjunction/core@2.80.0
  - @memberjunction/core-entities@2.80.0
  - @memberjunction/sqlserver-dataprovider@2.80.0
  - @memberjunction/core-actions@2.80.0
  - @memberjunction/ai-agents@2.80.0
  - @memberjunction/ai-prompts@2.80.0
  - @memberjunction/actions@2.80.0
  - @memberjunction/ai@2.80.0
  - @memberjunction/ai-anthropic@2.80.0
  - @memberjunction/ai-betty-bot@2.80.0
  - @memberjunction/ai-cerebras@2.80.0
  - @memberjunction/ai-groq@2.80.0
  - @memberjunction/ai-mistral@2.80.0
  - @memberjunction/ai-openai@2.80.0

## 2.79.0

### Patch Changes

- Updated dependencies [4bf2634]
- Updated dependencies [db0e5ed]
- Updated dependencies [bad1a60]
  - @memberjunction/ai-agents@2.79.0
  - @memberjunction/ai-prompts@2.79.0
  - @memberjunction/core-entities@2.79.0
  - @memberjunction/core-entities-server@2.79.0
  - @memberjunction/ai@2.79.0
  - @memberjunction/ai-anthropic@2.79.0
  - @memberjunction/ai-groq@2.79.0
  - @memberjunction/ai-mistral@2.79.0
  - @memberjunction/ai-openai@2.79.0
  - @memberjunction/actions@2.79.0
  - @memberjunction/core-actions@2.79.0
  - @memberjunction/sqlserver-dataprovider@2.79.0
  - @memberjunction/ai-betty-bot@2.79.0
  - @memberjunction/ai-cerebras@2.79.0
  - @memberjunction/core@2.79.0

## 2.78.0

### Minor Changes

- ef7c014: migration file

### Patch Changes

- 4652675: feat: add comprehensive AI CLI package with agent and action execution
  - Add @memberjunction/ai-cli package with oclif framework
  - Implement agents:list and agents:run commands for AI agent execution
  - Implement actions:list and actions:run commands for action execution
  - Add interactive chat mode for ongoing agent conversations
  - Support multiple output formats (compact, table, JSON)
  - Include comprehensive error handling and validation
  - Add service-based architecture with AgentService, ActionService, ValidationService
  - Integrate with MJ Provider for database connectivity and connection pooling
  - Add execution logging to .mj-ai/logs/ directory
  - Support dry-run validation and verbose output modes
  - Include comprehensive documentation and usage examples

  This CLI provides production-ready command-line access to 20+ AI agents and 30+ actions with full
  parameter validation and error handling.

  This changeset message follows conventional commit format with:
  - Type: feat (new feature)
  - Scope: Comprehensive description of the major addition
  - Details: Bullet points covering all the key functionality added
  - Impact: Clear statement about production readiness and capabilities

- Updated dependencies [ef7c014]
- Updated dependencies [06088e5]
  - @memberjunction/ai-agents@2.78.0
  - @memberjunction/ai@2.78.0
  - @memberjunction/ai-prompts@2.78.0
  - @memberjunction/core-entities@2.78.0
  - @memberjunction/ai-anthropic@2.78.0
  - @memberjunction/ai-betty-bot@2.78.0
  - @memberjunction/ai-cerebras@2.78.0
  - @memberjunction/ai-groq@2.78.0
  - @memberjunction/ai-mistral@2.78.0
  - @memberjunction/ai-openai@2.78.0
  - @memberjunction/actions@2.78.0
  - @memberjunction/sqlserver-dataprovider@2.78.0
  - @memberjunction/core-entities-server@2.78.0
  - @memberjunction/core-actions@2.78.0
  - @memberjunction/core@2.78.0
