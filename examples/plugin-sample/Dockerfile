# SPDX-License-Identifier: MIT-0
# Sample Lavin plugin (T-549). Go's standard library only, built as one static binary in an empty
# image, plus the Mozilla CA bundle for an https Lavin. Its SBOM (sbom.cdx.json) is then the sample,
# Go's standard library (BSD-3-Clause) and that bundle (MPL-2.0 AND MIT), so the install's licence
# gate passes with no exception. The build stage also checks gofmt and go vet. It runs as 65532 (Lavin
# also sets this user), on the read-only root file system Lavin gives it.
FROM golang:1.27.5-alpine@sha256:116c17d8c68fa18fe4d06e6701246279c4640780f2b45d91282fa33b3bc8e3b1 AS build
WORKDIR /src
COPY go.mod ./
COPY *.go ./
COPY web ./web
RUN test -z "$(gofmt -l .)" \
 && go vet ./... \
 && CGO_ENABLED=0 go build -trimpath -ldflags='-s -w -buildid=' -o /plugin .

FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /plugin /plugin
USER 65532:65532
EXPOSE 8080 8081
ENTRYPOINT ["/plugin"]
