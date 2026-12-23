# Code-Viewer — Architecture Diagram

_Generated deterministically by Strata (`./xray`)._

```mermaid
flowchart TD
  l1_actor_browser["Browser / Client (L1 actor)"]
  subgraph l1_system_root["Code-Viewer (L1 system)"]
    l2_container_pkg_strata_analyzer["@strata/analyzer (container)"]
    l2_container_pkg_strata_web["@strata/web (container)"]
  end
  l1_actor_browser -->|CALLS_HTTP: HTTPS| l1_system_root
```
