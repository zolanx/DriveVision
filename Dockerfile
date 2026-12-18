ARG NODE_IMAGE=node:24-alpine
ARG GO_IMAGE=golang:1.27-alpine
ARG NPM_REGISTRY=https://registry.npmmirror.com
ARG GOPROXY=https://goproxy.cn,direct

FROM ${NODE_IMAGE} AS web
WORKDIR /web
ARG NPM_REGISTRY
COPY web/package.json web/package-lock.json ./
RUN npm config set registry ${NPM_REGISTRY} && npm ci
COPY web/ ./
RUN npm run build

FROM ${GO_IMAGE} AS build
WORKDIR /src
ARG GOPROXY
ENV GOPROXY=${GOPROXY}
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=web /web/dist ./web/dist
ARG VERSION=1.1.0
RUN CGO_ENABLED=0 go build -trimpath \
      -ldflags "-s -w -X github.com/zolanx/drivevision/internal/api.Version=${VERSION}" \
      -o /out/drivevision ./cmd/drivevision

FROM alpine:3.20
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
RUN mkdir -p /data && chown 10001:10001 /data
COPY --from=build /out/drivevision /usr/local/bin/drivevision
USER 10001:10001
ENV DATA_DIR=/data
ENV TZ=Asia/Shanghai
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["drivevision", "healthcheck"]
ENTRYPOINT ["drivevision"]
CMD ["serve"]
