# Lavin sample plugin

A minimal plugin for [Lavin](../../docs/plugins/README.md) (T-549). It uses all four extension points:

- **Events:** subscribes to `case.created.v1`, `case.assigned.v1` and `case.closed.v1`, checks each delivery's ES256 signature, and handles each event id once (`events.go`).
- **API:** reads the case an event names with its own client token (`lavin.go`).
- **UI slots:** a `case.panel` with the case and its events, and a `settings.section` where a tenant admin stores the signing secret of a channel account (`slots.go`, `web/`).
- **Adapter:** a channel driver with the `text` capability; it checks Lavin's HMAC signature and sends each `client_msg_id` once (`adapter.go`). It only pretends to send.

Go standard library only, built into a static binary on `scratch` (about 4 MB), so the SBOM has two components: the Go standard library (BSD-3-Clause) and the CA bundle (MPL-2.0 AND MIT). State is in memory and is lost on restart.

Licence: [MIT-0](LICENSE). Copy it freely.

## Build the bundle

On Linux or macOS, from this folder, with Docker, `jq` and [cosign](https://github.com/sigstore/cosign):

```bash
docker build -t lavin-plugin-sample:0.1.0 .
mkdir -p bundle/image
docker save -o bundle/image.tar lavin-plugin-sample:0.1.0
tar -x -f bundle/image.tar -C bundle/image && rm bundle/image.tar
cp sbom.cdx.json bundle/
```

The manifest needs the digest of the linux/amd64 image manifest. With Docker's classic image store, `bundle/image/index.json` points to it directly. With the containerd image store, it points to an image index, and the digest is the `linux/amd64` entry of that index.

```bash
digest=$(jq -r '.manifests[0].digest' bundle/image/index.json)   # classic store
sbom=$(sha256sum bundle/sbom.cdx.json | cut -d' ' -f1)
jq --arg d "$digest" --arg s "$sbom" '. + {image: {digest: $d}, sbom: {sha256: $s}}' \
  lavin-plugin.json > bundle/lavin-plugin.json
cosign generate-key-pair   # once
cosign sign-blob --key cosign.key --use-signing-config=false --tlog-upload=false \
  --bundle bundle/lavin-plugin.sig bundle/lavin-plugin.json
```

## Install (operator)

```bash
mkdir -p infra/compose/plugins/trusted/lavin && cp cosign.pub infra/compose/plugins/trusted/lavin/
pnpm plugin:install examples/plugin-sample/bundle --ui-origin https://sample.plugins.example.ir
pnpm stack:up:plugins
```

Then two security admins enable it for the tenant in `/admin/plugins`. See the [runbook](../../docs/ops/runbooks/install-upgrade.md).

## Tests

```bash
pnpm --filter @lavin/plugin-sample test:integration
```

Needs Docker. The tests build this image, sign a bundle with a throwaway key, install it with the installer's own code and the real licence policy, and start it with stand-ins of Lavin's services. `sample.integration` drives the four extension points through the plugin's proxy; `sandbox.integration` checks the container's hardening, its environment and what it can reach.
