# @memberjunction/telephony-adapters

## 6.1.15

### Patch Changes

- Updated dependencies [a5688af]
- Updated dependencies [989fa01]
  - @memberjunction/core@6.1.15
  - @memberjunction/ai-agents@6.1.15
  - @memberjunction/generic-database-provider@6.1.15
  - @memberjunction/global@6.1.15
  - @memberjunction/ai-bridge-base@6.1.15
  - @memberjunction/ai-bridge-ringcentral@6.1.15
  - @memberjunction/ai-bridge-teams@6.1.15
  - @memberjunction/ai-bridge-twilio@6.1.15
  - @memberjunction/ai-bridge-vonage@6.1.15
  - @memberjunction/ai-bridge-server@6.1.15
  - @memberjunction/core-entities@6.1.15
  - @memberjunction/server-extensions-core@6.1.15

## 6.1.14

### Patch Changes

- Updated dependencies [bb1ac0b]
- Updated dependencies [2491d68]
- Updated dependencies [7d957d7]
- Updated dependencies [0844834]
- Updated dependencies [eb853b7]
- Updated dependencies [eb8a961]
- Updated dependencies [4b5b31c]
- Updated dependencies [7acf386]
- Updated dependencies [75f7ec9]
- Updated dependencies [3765ef3]
- Updated dependencies [29884f6]
- Updated dependencies [cdd712c]
- Updated dependencies [954c743]
- Updated dependencies [6ce6293]
  - @memberjunction/core@6.1.14
  - @memberjunction/generic-database-provider@6.1.14
  - @memberjunction/core-entities@6.1.14
  - @memberjunction/ai-agents@6.1.14
  - @memberjunction/global@6.1.14
  - @memberjunction/ai-bridge-base@6.1.14
  - @memberjunction/ai-bridge-ringcentral@6.1.14
  - @memberjunction/ai-bridge-teams@6.1.14
  - @memberjunction/ai-bridge-twilio@6.1.14
  - @memberjunction/ai-bridge-vonage@6.1.14
  - @memberjunction/ai-bridge-server@6.1.14
  - @memberjunction/server-extensions-core@6.1.14

## 6.1.13

### Patch Changes

- a632e2d: Security fix in server package versions and message limits (#6784).
  - Raises the minimum versions of `body-parser` (2.4.0, and 1.20.9 for the copy Express 4 uses), `ws` (8.23.0), `express-rate-limit` (8.2.2) and `@modelcontextprotocol/sdk` (1.32.2). Root `pnpm.overrides` keep older copies out of the lock file.
  - Each WebSocket server MJAPI creates now has a message size limit and closes the socket with code 1009 when a client sends a larger message: 1 MiB on the GraphQL subscriptions socket, 2 MiB on the realtime proxy tunnel, and 64 KiB on the Twilio and Vonage media sockets.
  - The MCP Server hands `POST /mcp/messages` requests straight to the SDK transport, which refuses a body larger than 4 MB.
  - From `@modelcontextprotocol/sdk` 1.32.0, MCP HTTP/SSE client transports only follow redirects that stay on the same origin. Configure MCP server URLs with their final host and port.

- Updated dependencies [8e4f9a4]
- Updated dependencies [7f658bc]
- Updated dependencies [656c48c]
- Updated dependencies [ce4ac8b]
- Updated dependencies [3504ef6]
- Updated dependencies [c7fed43]
- Updated dependencies [aac2d8c]
- Updated dependencies [8e2aa00]
- Updated dependencies [330836f]
- Updated dependencies [fd24b36]
- Updated dependencies [15a657f]
  - @memberjunction/ai-agents@6.1.13
  - @memberjunction/core-entities@6.1.13
  - @memberjunction/core@6.1.13
  - @memberjunction/generic-database-provider@6.1.13
  - @memberjunction/ai-bridge-base@6.1.13
  - @memberjunction/ai-bridge-ringcentral@6.1.13
  - @memberjunction/ai-bridge-teams@6.1.13
  - @memberjunction/ai-bridge-twilio@6.1.13
  - @memberjunction/ai-bridge-vonage@6.1.13
  - @memberjunction/ai-bridge-server@6.1.13
  - @memberjunction/server-extensions-core@6.1.13
  - @memberjunction/global@6.1.13

## 6.1.12

### Patch Changes

- Updated dependencies [634c80a]
- Updated dependencies [240be1a]
  - @memberjunction/core@6.1.12
  - @memberjunction/generic-database-provider@6.1.12
  - @memberjunction/ai-agents@6.1.12
  - @memberjunction/ai-bridge-base@6.1.12
  - @memberjunction/ai-bridge-ringcentral@6.1.12
  - @memberjunction/ai-bridge-teams@6.1.12
  - @memberjunction/ai-bridge-twilio@6.1.12
  - @memberjunction/ai-bridge-vonage@6.1.12
  - @memberjunction/ai-bridge-server@6.1.12
  - @memberjunction/core-entities@6.1.12
  - @memberjunction/server-extensions-core@6.1.12
  - @memberjunction/global@6.1.12

## 6.1.11

### Patch Changes

- Updated dependencies [8799d1a]
- Updated dependencies [6ce5c90]
  - @memberjunction/core@6.1.11
  - @memberjunction/generic-database-provider@6.1.11
  - @memberjunction/ai-agents@6.1.11
  - @memberjunction/ai-bridge-base@6.1.11
  - @memberjunction/ai-bridge-ringcentral@6.1.11
  - @memberjunction/ai-bridge-teams@6.1.11
  - @memberjunction/ai-bridge-twilio@6.1.11
  - @memberjunction/ai-bridge-vonage@6.1.11
  - @memberjunction/ai-bridge-server@6.1.11
  - @memberjunction/core-entities@6.1.11
  - @memberjunction/server-extensions-core@6.1.11
  - @memberjunction/global@6.1.11

## 6.1.10

### Patch Changes

- Updated dependencies [bbcd63a]
- Updated dependencies [6e0a473]
- Updated dependencies [1a940d5]
- Updated dependencies [a7d012e]
- Updated dependencies [98d07ba]
  - @memberjunction/global@6.1.10
  - @memberjunction/core@6.1.10
  - @memberjunction/generic-database-provider@6.1.10
  - @memberjunction/ai-agents@6.1.10
  - @memberjunction/ai-bridge-base@6.1.10
  - @memberjunction/ai-bridge-ringcentral@6.1.10
  - @memberjunction/ai-bridge-teams@6.1.10
  - @memberjunction/ai-bridge-twilio@6.1.10
  - @memberjunction/ai-bridge-vonage@6.1.10
  - @memberjunction/ai-bridge-server@6.1.10
  - @memberjunction/core-entities@6.1.10
  - @memberjunction/server-extensions-core@6.1.10

## 6.1.9

### Patch Changes

- Updated dependencies [0bb8c3c]
- Updated dependencies [146e8da]
- Updated dependencies [3445812]
- Updated dependencies [d163340]
- Updated dependencies [d163340]
  - @memberjunction/ai-agents@6.1.9
  - @memberjunction/global@6.1.9
  - @memberjunction/generic-database-provider@6.1.9
  - @memberjunction/ai-bridge-base@6.1.9
  - @memberjunction/ai-bridge-ringcentral@6.1.9
  - @memberjunction/ai-bridge-teams@6.1.9
  - @memberjunction/ai-bridge-twilio@6.1.9
  - @memberjunction/ai-bridge-vonage@6.1.9
  - @memberjunction/ai-bridge-server@6.1.9
  - @memberjunction/core@6.1.9
  - @memberjunction/core-entities@6.1.9
  - @memberjunction/server-extensions-core@6.1.9

## 6.1.8

### Patch Changes

- Updated dependencies [179ca30]
- Updated dependencies [9b68fcb]
  - @memberjunction/core@6.1.8
  - @memberjunction/ai-agents@6.1.8
  - @memberjunction/ai-bridge-base@6.1.8
  - @memberjunction/ai-bridge-ringcentral@6.1.8
  - @memberjunction/ai-bridge-teams@6.1.8
  - @memberjunction/ai-bridge-twilio@6.1.8
  - @memberjunction/ai-bridge-vonage@6.1.8
  - @memberjunction/ai-bridge-server@6.1.8
  - @memberjunction/generic-database-provider@6.1.8
  - @memberjunction/core-entities@6.1.8
  - @memberjunction/server-extensions-core@6.1.8
  - @memberjunction/global@6.1.8

## 6.1.7

### Patch Changes

- Updated dependencies [1e9bd0f]
- Updated dependencies [12663f0]
  - @memberjunction/core@6.1.7
  - @memberjunction/core-entities@6.1.7
  - @memberjunction/ai-agents@6.1.7
  - @memberjunction/ai-bridge-base@6.1.7
  - @memberjunction/ai-bridge-ringcentral@6.1.7
  - @memberjunction/ai-bridge-teams@6.1.7
  - @memberjunction/ai-bridge-twilio@6.1.7
  - @memberjunction/ai-bridge-vonage@6.1.7
  - @memberjunction/ai-bridge-server@6.1.7
  - @memberjunction/generic-database-provider@6.1.7
  - @memberjunction/server-extensions-core@6.1.7
  - @memberjunction/global@6.1.7

## 6.1.6

### Patch Changes

- Updated dependencies [6706862]
- Updated dependencies [581494e]
- Updated dependencies [f7c03d6]
- Updated dependencies [d1631cc]
- Updated dependencies [d820b5b]
- Updated dependencies [9687d7d]
- Updated dependencies [8b24792]
- Updated dependencies [337ac76]
- Updated dependencies [46dbac9]
- Updated dependencies [60f3af3]
- Updated dependencies [6c0b399]
- Updated dependencies [7ad9613]
- Updated dependencies [a603cf8]
- Updated dependencies [e175ac3]
- Updated dependencies [b2ff821]
- Updated dependencies [b741252]
- Updated dependencies [ceff031]
- Updated dependencies [3a16ad3]
- Updated dependencies [210155c]
- Updated dependencies [ae444b4]
  - @memberjunction/ai-agents@6.1.6
  - @memberjunction/generic-database-provider@6.1.6
  - @memberjunction/core@6.1.6
  - @memberjunction/global@6.1.6
  - @memberjunction/ai-bridge-server@6.1.6
  - @memberjunction/core-entities@6.1.6
  - @memberjunction/ai-bridge-base@6.1.6
  - @memberjunction/ai-bridge-ringcentral@6.1.6
  - @memberjunction/ai-bridge-teams@6.1.6
  - @memberjunction/ai-bridge-twilio@6.1.6
  - @memberjunction/ai-bridge-vonage@6.1.6
  - @memberjunction/server-extensions-core@6.1.6

## 6.1.5

### Patch Changes

- Updated dependencies [3910bd5]
- Updated dependencies [13d92ac]
- Updated dependencies [ad65a01]
- Updated dependencies [c3d7e50]
- Updated dependencies [0885fb6]
- Updated dependencies [ec5f382]
  - @memberjunction/core@6.1.5
  - @memberjunction/core-entities@6.1.5
  - @memberjunction/ai-agents@6.1.5
  - @memberjunction/generic-database-provider@6.1.5
  - @memberjunction/ai-bridge-base@6.1.5
  - @memberjunction/ai-bridge-ringcentral@6.1.5
  - @memberjunction/ai-bridge-teams@6.1.5
  - @memberjunction/ai-bridge-twilio@6.1.5
  - @memberjunction/ai-bridge-vonage@6.1.5
  - @memberjunction/ai-bridge-server@6.1.5
  - @memberjunction/server-extensions-core@6.1.5
  - @memberjunction/global@6.1.5

## 6.1.4

### Patch Changes

- Updated dependencies [6a3e1d2]
  - @memberjunction/core@6.1.4
  - @memberjunction/core-entities@6.1.4
  - @memberjunction/ai-agents@6.1.4
  - @memberjunction/ai-bridge-base@6.1.4
  - @memberjunction/ai-bridge-ringcentral@6.1.4
  - @memberjunction/ai-bridge-teams@6.1.4
  - @memberjunction/ai-bridge-twilio@6.1.4
  - @memberjunction/ai-bridge-vonage@6.1.4
  - @memberjunction/ai-bridge-server@6.1.4
  - @memberjunction/generic-database-provider@6.1.4
  - @memberjunction/server-extensions-core@6.1.4
  - @memberjunction/global@6.1.4

## 6.1.3

### Patch Changes

- Updated dependencies [747a8f4]
- Updated dependencies [7cdf2cc]
- Updated dependencies [3707f26]
- Updated dependencies [5e937c4]
  - @memberjunction/ai-agents@6.1.3
  - @memberjunction/core@6.1.3
  - @memberjunction/generic-database-provider@6.1.3
  - @memberjunction/ai-bridge-base@6.1.3
  - @memberjunction/ai-bridge-ringcentral@6.1.3
  - @memberjunction/ai-bridge-teams@6.1.3
  - @memberjunction/ai-bridge-twilio@6.1.3
  - @memberjunction/ai-bridge-vonage@6.1.3
  - @memberjunction/ai-bridge-server@6.1.3
  - @memberjunction/core-entities@6.1.3
  - @memberjunction/server-extensions-core@6.1.3
  - @memberjunction/global@6.1.3

## 6.1.2

### Patch Changes

- Updated dependencies [e1a8894]
- Updated dependencies [283f83d]
- Updated dependencies [dbc5b7d]
- Updated dependencies [6e2f000]
  - @memberjunction/core-entities@6.1.2
  - @memberjunction/ai-agents@6.1.2
  - @memberjunction/ai-bridge-server@6.1.2
  - @memberjunction/generic-database-provider@6.1.2
  - @memberjunction/ai-bridge-base@6.1.2
  - @memberjunction/ai-bridge-ringcentral@6.1.2
  - @memberjunction/ai-bridge-teams@6.1.2
  - @memberjunction/ai-bridge-twilio@6.1.2
  - @memberjunction/ai-bridge-vonage@6.1.2
  - @memberjunction/core@6.1.2
  - @memberjunction/global@6.1.2
  - @memberjunction/server-extensions-core@6.1.2

## 6.1.1

### Patch Changes

- Updated dependencies [f219477]
  - @memberjunction/core@6.1.1
  - @memberjunction/ai-agents@6.1.1
  - @memberjunction/ai-bridge-base@6.1.1
  - @memberjunction/ai-bridge-ringcentral@6.1.1
  - @memberjunction/ai-bridge-teams@6.1.1
  - @memberjunction/ai-bridge-twilio@6.1.1
  - @memberjunction/ai-bridge-vonage@6.1.1
  - @memberjunction/ai-bridge-server@6.1.1
  - @memberjunction/generic-database-provider@6.1.1
  - @memberjunction/core-entities@6.1.1
  - @memberjunction/server-extensions-core@6.1.1
  - @memberjunction/global@6.1.1

## 6.1.0

### Patch Changes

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
- Updated dependencies [c42c0e8]
- Updated dependencies [79483bf]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [f6a4341]
- Updated dependencies [67e4c9e]
- Updated dependencies [8206993]
- Updated dependencies [1a2ce13]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [199eb2b]
- Updated dependencies [1940a4d]
- Updated dependencies [489aecd]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [711c208]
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
- Updated dependencies [a5f92d2]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [b9de989]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [be0bdb2]
- Updated dependencies [a723521]
- Updated dependencies [5f33ca8]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [d0568e6]
- Updated dependencies [23c2521]
- Updated dependencies [44fca09]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [8d0d45a]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [9fc0e2d]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [e26c866]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [7a630ba]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [c11f8c6]
- Updated dependencies [1748491]
- Updated dependencies [45ca475]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [0db6105]
- Updated dependencies [d7feeae]
- Updated dependencies [7fefca2]
- Updated dependencies [cda0187]
- Updated dependencies [f2f1491]
- Updated dependencies [a1a8989]
- Updated dependencies [29c3dc8]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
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
- Updated dependencies [88f8898]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/ai-agents@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/generic-database-provider@6.1.0
  - @memberjunction/server-extensions-core@6.1.0
  - @memberjunction/ai-bridge-base@6.1.0
  - @memberjunction/ai-bridge-ringcentral@6.1.0
  - @memberjunction/ai-bridge-teams@6.1.0
  - @memberjunction/ai-bridge-twilio@6.1.0
  - @memberjunction/ai-bridge-vonage@6.1.0
  - @memberjunction/ai-bridge-server@6.1.0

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
- Updated dependencies [45ca475]
- Updated dependencies [4cdfdcf]
- Updated dependencies [35ace7c]
- Updated dependencies [88f8898]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/ai-agents@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/generic-database-provider@6.1.0-edge.7
  - @memberjunction/server-extensions-core@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/ai-bridge-base@6.1.0-edge.7
  - @memberjunction/ai-bridge-ringcentral@6.1.0-edge.7
  - @memberjunction/ai-bridge-teams@6.1.0-edge.7
  - @memberjunction/ai-bridge-twilio@6.1.0-edge.7
  - @memberjunction/ai-bridge-vonage@6.1.0-edge.7
  - @memberjunction/ai-bridge-server@6.1.0-edge.7
