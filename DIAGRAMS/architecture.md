# Code-Viewer — Architecture Diagram

_Generated deterministically by Strata (`./xray`)._

```mermaid
flowchart TD
  l1_actor_browser["Browser / Client (L1 actor)"]
  subgraph l1_system_root["Code-Viewer (L1 system)"]
    l2_container_client_ui["Client UI (container)"]
    l2_container_pkg_strata_analyzer["@strata/analyzer (container)"]
    l2_container_pkg_strata_web["@strata/web (container)"]
    l2_container_server_api["Server / API (container)"]
    l2_container_test_suite["Test Suite (container)"]
  end
  l1_actor_browser -->|CALLS_HTTP: HTTPS| l1_system_root
  l4_service_packages_web_src_app_16h2mt -->|CALLS_INTERNAL| l4_service_packages_web_src_components_contractcard_1ji3y7
  l4_service_packages_web_src_app_16h2mt -->|CALLS_INTERNAL| l4_service_packages_web_src_components_spatialcanvas_8chkmm
```
