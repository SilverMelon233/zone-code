# 把本地文件迁移到 Zone

本文说明如何把本地工作目录中的**文件**迁移到一个已经建好的 Zone，并在迁移完成后为项目写好 `README.md` 与 `DEVELOP.md`。

> 本文只涉及文件迁移，**不迁移会话**。请勿调用 `/api/experimental/session/export`、`/api/experimental/session/import` 或任何会话迁移接口。

## 0. 基本约定

- 每个 Zone 的根目录是 `/home/<zone>`，所有文件都必须放在该目录下。
- Zone 内不能通过 IP 访问其他 Zone，只能通过 `*.zonelocal` 域名经网关访问；迁移文件不需要走网关，直接调用 zonecode / zone-daemon 的 HTTP API 即可。
- Zone 内以独立 UID 运行，受 cgroup v2 的资源限制（内存、CPU、PID）。
- 迁移目标必须是一个**已经存在的 Zone**。如果还没有，先在 ZoneCode Web UI 中点击 “Add zone / 添加区域” 创建，默认配额为 0.5 CPU / 1 GiB 内存 / 1024 PIDs。

## 1. 认证

### 1.1 ZoneCode HTTP API

ZoneCode 使用 HTTP Basic Auth，用户名为固定值 `zonecode`，密码来自 Kubernetes Secret `zonecode-auth`：

```bash
ZC=http://127.0.0.1:4096   # 先执行 kubectl -n develop port-forward svc/zonecode 4096:80
ZC_PASS=$(kubectl -n develop get secret zonecode-auth -o jsonpath='{.data.password}' | base64 -d)
AUTH="-u zonecode:$ZC_PASS"
```

所有请求都必须指定 `zone` 参数（查询参数 `?zone=<name>` 或请求头 `x-zonecode-zone: <name>`）。**没有默认 Zone**，不传会返回 400。

### 1.2 zone-daemon HTTP API

zone-daemon 使用 Bearer Token，Token 配置在 zonecode 的 ConfigMap 中：

```bash
ZD=http://127.0.0.1:8080    # 先执行 kubectl -n sandbox port-forward svc/zone-daemon 8080:8080
ZD_TOKEN=$(kubectl -n develop get configmap zonecode-config \
  -o jsonpath='{.data.zonecode\.jsonc}' |
  python3 -c 'import sys,json; print(json.loads(sys.stdin.read())["zone_daemon"]["token"])')
ZD_AUTH="Authorization: Bearer $ZD_TOKEN"
```

也可以直接从 `sandbox/dev` Pod 内读取：

```bash
kubectl -n sandbox exec dev -- cat /root/zones/run/http.token
```

## 2. 确认目标 Zone 存在

```bash
ZONE=myzone

curl -s $AUTH "$ZC/api/zone"
# {"data":[{"name":"myzone","home":"/home/myzone","workspaceID":"zone:myzone", ...}]}
```

也可以直接问 zone-daemon：

```bash
curl -s -H "$ZD_AUTH" "$ZD/v1/zones"
# {"ok":true,"zones":[{"name":"myzone","home":"/home/myzone","id":3,"ip":"10.200.3.2", ...}]}
```

目标 Zone 的根目录固定为 `/home/$ZONE`。下文以 `/home/myzone` 为例。

## 3. 迁移方式

### 方式 A：通过 ZoneCode 的 HTTP API 上传（适合少量文件）

`POST /api/experimental/fs/write` 的请求体是文件的原始字节，`path` 可以是相对 Zone 根目录的路径，也可以是 `/home/<zone>/...` 绝对路径；父目录会自动创建。

```bash
# 上传本地文件 ./notes.md 到 /home/myzone/proj/notes.md
curl -s $AUTH -X POST \
  "$ZC/api/experimental/fs/write?zone=$ZONE&path=proj/notes.md" \
  -H 'Content-Type: application/octet-stream' \
  --data-binary @./notes.md
```

返回：

```json
{"zone":{"zone":"myzone","directory":"/home/myzone"},"data":{"path":"/home/myzone/proj/notes.md"}}
```

读取、列目录、搜索：

```bash
# 读取文件
curl -s $AUTH "$ZC/api/fs/read/proj/notes.md?zone=$ZONE"

# 列出目录（path 相对 Zone 根目录；省略 path 即列 Zone 根目录）
curl -s $AUTH "$ZC/api/fs/list?zone=$ZONE&path=proj"

# 递归查找
curl -s $AUTH "$ZC/api/fs/find?zone=$ZONE&query=notes"
```

### 方式 B：打包上传 + 在 Zone 内解压（推荐，适合整个项目）

逐个文件上传会丢失符号链接、权限位和空目录；整个项目建议用 `tar` 打包后上传，再在 Zone 内解压。

#### B.1 本地打包并上传

```bash
NAME=my-project

tar -C ./$NAME -czf /tmp/$NAME.tgz .

curl -s $AUTH -X POST \
  "$ZC/api/experimental/fs/write?zone=$ZONE&path=tmp/$NAME.tgz" \
  -H 'Content-Type: application/octet-stream' \
  --data-binary @/tmp/$NAME.tgz
```

#### B.2 在 Zone 内解压

通过 zone-daemon 的进程 API 在 Zone 内执行命令。命令在 Zone 的隔离环境（独立 UID、Landlock、cgroup）中运行：

```bash
curl -s -H "$ZD_AUTH" -H 'Content-Type: application/json' -X POST \
  "$ZD/v1/zones/$ZONE/procs" \
  -d "{
    \"argv\": [\"sh\", \"-c\", \"mkdir -p /home/$ZONE/$NAME && tar -xzf /home/$ZONE/tmp/$NAME.tgz -C /home/$ZONE/$NAME\"],
    \"cwd\": \"/home/$ZONE\",
    \"mode\": \"stream\",
    \"env\": {}
  }"
```

返回：

```json
{"ok":true,"proc":"proc_xxx","pid":35611,"zone":"myzone"}
```

等待结束并查看输出：

```bash
PROC=proc_xxx

# 等待退出，返回最终状态和退出码
curl -s -H "$ZD_AUTH" "$ZD/v1/procs/$PROC/wait"

# 实时输出（SSE，event: output / exit）
curl -N -H "$ZD_AUTH" -H 'Accept: text/event-stream' \
  "$ZD/v1/procs/$PROC/output?from=0"
```

如果不想实时看输出，也可以在启动时使用 `"mode":"file"` 并指定 `"outputFile":"/home/$ZONE/tmp/migrate.log"`，结束后用 fs API 读取该日志。

#### B.3 清理临时压缩包

```bash
curl -s -H "$ZD_AUTH" -H 'Content-Type: application/json' -X POST \
  "$ZD/v1/zones/$ZONE/fs" \
  -d "{\"op\":\"remove\",\"path\":\"/home/$ZONE/tmp/$NAME.tgz\"}"
```

### 方式 C：直接调用 zone-daemon 的 fs API

zone-daemon 的文件 API 是 `POST /v1/zones/{zone}/fs`，所有操作共用这一个端点，用请求体里的 `op` 区分。`path` 必须是 Zone 内的绝对路径，越界会被拒绝。

```bash
B64=$(base64 -w0 ./hello.txt)

curl -s -H "$ZD_AUTH" -H 'Content-Type: application/json' -X POST \
  "$ZD/v1/zones/$ZONE/fs" \
  -d "{\"op\":\"write\",\"path\":\"/home/$ZONE/hello.txt\",\"data\":\"$B64\"}"
```

支持的 `op`：

| op | 请求体 | 说明 |
|---|---|---|
| `write` | `{"op":"write","path":"/home/<zone>/a.txt","data":"base64"}` | 写文件，自动创建父目录 |
| `append` | `{"op":"append","path":"...","data":"base64"}` | 追加内容 |
| `read` | `{"op":"read","path":"..."}` 或 `{"op":"read","path":"...","range":true,"offset":0,"length":1024}` | 读文件，返回 base64 |
| `stat` | `{"op":"stat","path":"...","follow":false}` | 文件信息 |
| `list` | `{"op":"list","path":"/home/<zone>"}` | 列目录，返回 `entries:[{name,type}]` |
| `mkdir` | `{"op":"mkdir","path":"/home/<zone>/proj"}` | 创建目录 |
| `move` | `{"op":"move","path":"...","dest":"..."}` | 移动/重命名 |
| `remove` | `{"op":"remove","path":"..."}` | 删除文件或目录（目录递归删除） |

失败返回：

```json
{"ok":false,"err_code":"failed","error":"path \"/etc/evil\" is outside zone \"myzone\" (/home/myzone)"}
```

## 4. 为项目写好 README.md 和 DEVELOP.md

迁移完成后，必须在项目目录（或 Zone 根目录，视项目而定）补全两份说明文件：

- `README.md`：写给使用者，说明项目用途、目录结构、如何运行、常用命令、环境变量、对外服务端口等。
- `DEVELOP.md`：写给维护者/开发者（类似 `AGENTS.md`），说明架构、代码约定、构建与测试方法、调试方式、注意事项等。

Zone 根目录默认已有占位文件 `/home/<zone>/README.md` 和 `/home/<zone>/DEVELOP.md`；如果是把项目放在 `/home/<zone>/<project>` 下，则在该项目目录里创建这两份文件。

### 4.1 用 ZoneCode API 写文件

```bash
cat > /tmp/README.md <<'EOF'
# my-project

## 用途
描述这个项目做什么。

## 运行
```bash
# 常用命令
```

## 目录结构
- `src/`：源码
- `scripts/`：脚本
EOF

curl -s $AUTH -X POST \
  "$ZC/api/experimental/fs/write?zone=$ZONE&path=$NAME/README.md" \
  -H 'Content-Type: application/octet-stream' \
  --data-binary @/tmp/README.md

cat > /tmp/DEVELOP.md <<'EOF'
# DEVELOP.md

## 架构
说明模块划分与关键流程。

## 开发约定
- 代码风格、提交约定、目录规范。

## 构建与测试
```bash
# 构建、测试命令
```

## 调试与注意事项
- 常见问题、环境依赖、不要做的事。
EOF

curl -s $AUTH -X POST \
  "$ZC/api/experimental/fs/write?zone=$ZONE&path=$NAME/DEVELOP.md" \
  -H 'Content-Type: application/octet-stream' \
  --data-binary @/tmp/DEVELOP.md
```

### 4.2 用 zone-daemon API 写文件

```bash
B64=$(base64 -w0 /tmp/README.md)
curl -s -H "$ZD_AUTH" -H 'Content-Type: application/json' -X POST \
  "$ZD/v1/zones/$ZONE/fs" \
  -d "{\"op\":\"write\",\"path\":\"/home/$ZONE/$NAME/README.md\",\"data\":\"$B64\"}"

B64=$(base64 -w0 /tmp/DEVELOP.md)
curl -s -H "$ZD_AUTH" -H 'Content-Type: application/json' -X POST \
  "$ZD/v1/zones/$ZONE/fs" \
  -d "{\"op\":\"write\",\"path\":\"/home/$ZONE/$NAME/DEVELOP.md\",\"data\":\"$B64\"}"
```

### 4.3 在 Zone 内用命令写

也可以在方式 B 解压之后，用 zone-daemon 的 procs API 在 Zone 内执行脚本生成文件；文件的所有者和权限会自动是 Zone 自己的 UID。

## 5. 验证迁移结果

```bash
# 列出项目目录
curl -s $AUTH "$ZC/api/fs/list?zone=$ZONE&path=$NAME"

# 检查 README.md / DEVELOP.md 是否存在并可读
curl -s $AUTH "$ZC/api/fs/read/$NAME/README.md?zone=$ZONE"
curl -s $AUTH "$ZC/api/fs/read/$NAME/DEVELOP.md?zone=$ZONE"

# 用 zone-daemon 确认文件属主
curl -s -H "$ZD_AUTH" -H 'Content-Type: application/json' -X POST \
  "$ZD/v1/zones/$ZONE/fs" -d "{\"op\":\"stat\",\"path\":\"/home/$ZONE/$NAME/README.md\"}"
```

然后可以在 ZoneCode Web UI 中打开该 Zone 的会话，让 Agent 在 `/home/<zone>` 中工作。Agent 启动时会自动读取 `ZONEINFO.md`、`README.md`、`DEVELOP.md`。

## 6. 完整脚本示例

```bash
#!/usr/bin/env bash
set -euo pipefail

ZONE="${1:?usage: migrate.sh <zone> <local-dir>}"
DIR="${2:?usage: migrate.sh <zone> <local-dir>}"
NAME=$(basename "$DIR")

ZC=${ZC:-http://127.0.0.1:4096}
ZD=${ZD:-http://127.0.0.1:8080}
ZC_PASS=$(kubectl -n develop get secret zonecode-auth -o jsonpath='{.data.password}' | base64 -d)
ZD_TOKEN=$(kubectl -n develop get configmap zonecode-config \
  -o jsonpath='{.data.zonecode\.jsonc}' |
  python3 -c 'import sys,json; print(json.loads(sys.stdin.read())["zone_daemon"]["token"])')

# 1. 确认 Zone 存在
curl -sf -u "zonecode:$ZC_PASS" "$ZC/api/zone" |
  python3 -c 'import sys,json; z=sys.argv[1]; names=[x["name"] for x in json.load(sys.stdin)["data"]]; assert z in names, f"zone {z} not found: {names}"' "$ZONE"

# 2. 本地打包并上传
tar -C "$DIR" -czf "/tmp/$NAME.tgz" .
curl -sf -u "zonecode:$ZC_PASS" -X POST \
  "$ZC/api/experimental/fs/write?zone=$ZONE&path=tmp/$NAME.tgz" \
  -H 'Content-Type: application/octet-stream' \
  --data-binary "@/tmp/$NAME.tgz"

# 3. 在 Zone 内解压
PROC=$(curl -sf -H "Authorization: Bearer $ZD_TOKEN" -H 'Content-Type: application/json' \
  -X POST "$ZD/v1/zones/$ZONE/procs" \
  -d "{\"argv\":[\"sh\",\"-c\",\"mkdir -p /home/$ZONE/$NAME && tar -xzf /home/$ZONE/tmp/$NAME.tgz -C /home/$ZONE/$NAME\"],\"cwd\":\"/home/$ZONE\",\"mode\":\"stream\",\"env\":{}}" |
  python3 -c 'import sys,json; print(json.load(sys.stdin)["proc"])')
curl -sf -H "Authorization: Bearer $ZD_TOKEN" "$ZD/v1/procs/$PROC/wait" >/dev/null

# 4. 清理临时压缩包
curl -sf -H "Authorization: Bearer $ZD_TOKEN" -H 'Content-Type: application/json' \
  -X POST "$ZD/v1/zones/$ZONE/fs" \
  -d "{\"op\":\"remove\",\"path\":\"/home/$ZONE/tmp/$NAME.tgz\"}" >/dev/null

echo "迁移完成: /home/$ZONE/$NAME"
echo "请检查并按需补全 /home/$ZONE/$NAME/README.md 和 DEVELOP.md"
```

## 7. 注意事项

- 只能把文件写到 `/home/<zone>` 内，越界会被拒绝（`path ... is outside zone ...`）。
- 不要迁移会话，不要调用 session 导入/导出接口。
- 不要把文件写到 hostPath 或节点本地路径；所有文件操作必须走 ZoneCode / zone-daemon 的 HTTP API。
- 临时文件放在 `/home/<zone>/tmp`，解压完清理压缩包。
- 解压后确认符号链接和可执行权限正确；Zone 内需要运行的脚本要保留 `+x`。
- 迁移完成后务必补全 `README.md` 和 `DEVELOP.md`，说明项目用途、运行方式、开发约定和测试方法。
- 如果项目需要常驻服务，按 `ZONEINFO.md` 的说明在 `$HOME/service/<name>/run` 中配置（参考 Zone 内 `ZONEINFO.md`）。
