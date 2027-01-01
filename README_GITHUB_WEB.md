# Registration Metadata First — patch

Replace these files in the repository:
- `apps-script/Code.gs` → Apps Script project `Code.gs`
- `scripts/postprocess_registration.py` → same path in GitHub repository

The checkpoint explains the design and deployment requirements.

After replacing `Code.gs`, save/deploy the Apps Script web app version. The new registration flow dispatches `shelf_metadata_changed` immediately after `branches.json` is committed. The existing Cloudflare workflow builds an empty catalog entry when no R2 snapshot exists. Drive scanning remains independent and fills the shelf later.
