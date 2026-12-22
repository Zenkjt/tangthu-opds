# Upload Yến 3 Catalog V3 to its isolated R2 bucket

This is a one-time initial publication. It does not run Google Drive scans, does not modify the existing Pages workflow, and does not deploy or edit production Workers.

## Files to add to the repository

Copy these files into the repository without replacing existing workflows:

- `catalog-v3/build_yen3_web.py`
- `catalog-v3/validate_yen3_web.py`
- `catalog-v3/upload_yen3_r2.py`
- `catalog-v3/worker.js`
- `.github/workflows/upload-yen3-catalog-v3.yml`

## GitHub Secrets

In repository Settings → Secrets and variables → Actions → New repository secret, create:

- `YEN3_R2_ACCOUNT_ID`
- `YEN3_R2_ACCESS_KEY_ID`
- `YEN3_R2_SECRET_ACCESS_KEY`

All three values are from the R2 API credential. Never put the secret access key in a file or commit.

## One-time payload transport

The prepared payload ZIP is a temporary transport asset, not the long-term catalog store. Upload it to a GitHub Release:

- Release tag: `yen3-v3-initial-payload`
- Asset: `CATALOG_V3_YEN3_R2_PAYLOAD_fe008d20216b498a8815f92303174497.zip`

The workflow downloads this asset and uploads the extracted objects to the dedicated R2 bucket. Once the R2 publication and read-back checks pass, the release asset can be deleted; R2 is the durable data store.

## Run

GitHub → Actions → **Upload Yến 3 Catalog V3 to isolated R2** → Run workflow. Keep the default release tag and asset name.

The workflow uploads immutable generation and web objects, reads every object back, checks SHA-256, and writes `active-generation.json` last. It refuses to overwrite an existing immutable object with different bytes or activate a different generation over an existing active pointer.

## Expected result

- Bucket: `tangthu-catalog-v3-staging`
- Generation: `fe008d20216b498a8815f92303174497`
- Catalog records: 117,395
- Folder records: 19,877
- File records: 97,518
- Search pages: 98

## Important

This workflow only uploads data. It does not deploy `worker.js`, change `tangthu-storage-api`, modify `cloudflare.yml`, or publish Yến 3 on the website/OPDS. Those are separate steps after the R2 data is confirmed.
