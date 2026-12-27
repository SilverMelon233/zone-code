FROM alpine AS base

ARG BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=${BUN_RUNTIME_TRANSPILER_CACHE_PATH}
RUN apk add --no-cache libgcc libstdc++

FROM base AS build-amd64
COPY dist/cli-linux-x64-baseline-musl/bin/zonecode /usr/local/bin/zonecode

FROM base AS build-arm64
COPY dist/cli-linux-arm64-musl/bin/zonecode /usr/local/bin/zonecode

ARG TARGETARCH
FROM build-${TARGETARCH}
RUN ln -s zonecode /usr/local/bin/zonecode2 && zonecode --version && zonecode2 --version
ENTRYPOINT ["zonecode"]
