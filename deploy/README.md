# 部署

本目录是部署资产：怎么把 dsh-ops 装到云服务器上，并让它以最小权限运行。

部署的具体步骤是教程，放在本文件的"步骤"一节；设计理由在 `.agents/notes/`，安全模型在 [docs/scope-and-boundaries.md](../docs/scope-and-boundaries.md#security)。

## 目标形态

```
浏览器 → Caddy(HTTPS + Basic Auth) → DSH Web(127.0.0.1:5570) → ops-sentinel 插件
                                        │
                     ┌──────────────────┼──────────────────┐
                     ▼                  ▼                  ▼
              报告 /var/dsh-ops/   系统日志只读         session 清理
                workspace/reports  /var/log, /proc     外部 cron
```

## 文件清单

| 文件 | 作用 |
|---|---|
| `dsh-ops-web.service` | systemd 单元，以 `dsh-ops` 账号运行 DSH web |
| `Caddyfile.example` | 反向代理 + 自动 HTTPS + Basic Auth |
| `session-cleanup.sh` | 删除 30 天前或第 50 个之后的 session |
| `session-cleanup.cron` | 每日执行清理 |
| `setup.sh` | 创建账号、目录、权限（幂等，可重复执行） |

## 前置条件

- Ubuntu 22.04 或更新；
- 已安装 Node 24 与 pnpm；
- 已安装 DSH（`npm i -g @deepseek-ai/dsh` 或从源码构建）；
- 一个可用的域名（用于 HTTPS）与 DeepSeek API Key。

## 步骤

### 1. 创建服务账号与目录

```sh
sudo ./setup.sh
```

脚本创建 `dsh-ops` 用户、`/var/dsh-ops` 目录树、把用户加入 `adm` 组（读取 `/var/log`），并确认该账号没有 sudo 与 docker 权限。

### 2. 安装插件

```sh
sudo -u dsh-ops pnpm install
sudo -u dsh-ops pnpm run build
```

### 3. 配置 API Key

```sh
sudo install -d -o dsh-ops -g dsh-ops -m 700 /var/dsh-ops/.secrets
sudo -u dsh-ops sh -c 'printf %s "$YOUR_KEY" > /var/dsh-ops/.secrets/deepseek-key'
sudo chmod 600 /var/dsh-ops/.secrets/deepseek-key
```

### 4. 配置 profile

把 `packages/ops/ops-sentinel/cordis.patch.yml` 合并进 `/home/dsh-ops/.dsh/profiles/ops-web.yml`。模板见包内 README。

### 5. 反向代理

```sh
sudo cp Caddyfile.example /etc/caddy/Caddyfile
# 修改域名与 Basic Auth 密码哈希：caddy hash-password
sudo systemctl reload caddy
```

### 6. 启动服务

```sh
sudo cp dsh-ops-web.service /etc/systemd/system/
sudo systemctl enable --now dsh-ops-web
sudo systemctl status dsh-ops-web
```

### 7. 定时清理

```sh
sudo cp session-cleanup.sh /usr/local/bin/dsh-ops-session-cleanup.sh
sudo chmod 755 /usr/local/bin/dsh-ops-session-cleanup.sh
sudo cp session-cleanup.cron /etc/cron.d/dsh-ops-session-cleanup
```

验证（不实际删除）：

```sh
sudo -u dsh-ops /usr/local/bin/dsh-ops-session-cleanup.sh --dry-run
```

## 验证清单

- [ ] `systemctl status dsh-ops-web` 是 active；
- [ ] 浏览器访问域名能打开，且要求 Basic Auth；
- [ ] DSH 登录页要求 token；
- [ ] 8 个 ops 工具可见，DSH 自带的 bash/write/edit 不可见；
- [ ] 一次巡检能产出报告到 `/var/dsh-ops/workspace/reports/{date}/`；
- [ ] `sudo -u dsh-ops sudo ls /root` 被拒绝；
- [ ] 清理脚本 `--dry-run` 输出合理。

## 回滚

```sh
sudo systemctl disable --now dsh-ops-web
sudo rm /etc/systemd/system/dsh-ops-web.service
sudo rm /etc/cron.d/dsh-ops-session-cleanup
```

报告与审计数据保留在 `/var/dsh-ops/workspace`，手动删除需确认。
