# C287 P0-02 — moderate after merge

SHA: 6b687225bafa508456e02437a0e198234f6f3473

| # | module | decision | why | title |
|---|---|---|---|---|
| 1 | `file-type` | **fix** | upload/MIME path — prefer bump when available | file-type affected by infinite loop in ASF parser on malformed input with zero-size sub-header |
| 2 | `file-type` | **fix** | upload/MIME path — prefer bump when available | file-type: ZIP Decompression Bomb DoS via [Content_Types].xml entry |
| 3 | `@nestjs/core` | **accept** | framework; Nest upgrade OUT of P0-02 | @nestjs/core Improperly Neutralizes Special Elements in Output Used by a Downstream Component ('Injection') |
| 4 | `uuid` | **accept** | buf overload edge-case; needs inventory | uuid: Missing buffer bounds check in v3/v5/v6 when buf is provided |
| 5 | `qs` | **accept** | express query parser; coordinated stack bump | qs has a remotely triggerable DoS: qs.stringify crashes with TypeError on null/undefined entries in comma-format arrays when encodeValuesOnly is set |
| 6 | `qs` | **accept** | express query parser; coordinated stack bump | qs array-limit bypass via bracket-key comma parsing |
| 7 | `qs` | **accept** | express query parser; coordinated stack bump | qs: Denial of Service via Attacker Controlled isBuffer |
| 8 | `ip-address` | **accept** | proxy-addr forced; residual ip-address advisories | ip-address: Address6.isLinkLocal() recognizes fe80::/64 rather than fe80::/10, allowing SSRF and trust-boundary bypass to on-link hosts |
| 9 | `ip-address` | **accept** | proxy-addr forced; residual ip-address advisories | ip-address: no classifier recognizes the NAT64 local-use range 64:ff9b:1::/48, allowing SSRF and trust-boundary bypass |
| 10 | `ip-address` | **accept** | proxy-addr forced; residual ip-address advisories | ip-address: isInSubnet() and isHostInSubnet() compare addresses of different families as if they shared an address space, allowing an allowlist check to admit an address outside its range |
| 11 | `ip-address` | **accept** | proxy-addr forced; residual ip-address advisories | ip-address: Address6 builds a parse diagnostic proportional to the input with no length bound, allowing a single long string to stall or crash the process |
| 12 | `brace-expansion` | **accept** | forced 1.1.20/2.1.6; residual rewrite DoS | brace-expansion: Quadratic-time expansion of the `{a},b}` rewrite causes CPU denial of service |
| 13 | `fast-copy` | **accept** | transitive deep-nest DoS | fast-copy: Stack exhaustion in fast-copy when copying deeply-nested values |
| 14 | `ip-address` | **accept** | proxy-addr forced; residual ip-address advisories | ip-address: Address6 matches a zone identifier in quadratic time ahead of its length limit, allowing a single long string to stall the process |
| 15 | `qs` | **accept** | express query parser; coordinated stack bump | qs : qs.stringify with arrayFormat 'comma' throws an uncaught TypeError on array elements carrying a non-callable own toString (DoS) |
| 16 | `minimatch` | **accept** | transitive via glob tooling | minimatch has potential denial of service via globparts amplification |
| 17 | `glob` | **accept** | forced 10.5.0; residual AbortSignal advisory | Glob: AbortSignal cancellation bypass allows post-timeout filesystem traversal |

Владельцу: **accept** = принять риск до отдельного bump; **fix** = планировать точечный апдейт (`file-type` ×2).
Critical/high: **0 / 0**. Audit exit 1 только из-за moderate.
Риск overrides: glob 7→10 и js-yaml 3→4 — отмечены в CODEX-P0-02-REPORT; на SHA merge tsc/unit/build зелёные.
