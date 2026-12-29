# Anifin Site

Anifin 动漫库的静态浏览站点，部署在 GitHub Pages。页面提供首页季度切换、评分 / 标题 / 集数排序、作品卡片和作品详情中的季集列表。

## 数据生成

GitHub Actions 每天 UTC 03:15 以及手动触发时，从 `zccrs/anifin-meta` 的 `master` 读取年度仓列表，并把年度 meta 子仓更新到 `.gitmodules` 配置的 live branch（当前为 `main`）。构建从同一分支读取 `catalog.json.gz`；少数没有 catalog 的旧仓从更新后的年度 NFO 目录生成。海报和 fanart URL 使用 sidecar 指定的实际文件名与 media repo live branch，页面不锁 commit SHA。运行：

```sh
node scripts/build-data.mjs source data/catalog.json
```

脚本合并年度 live branch catalog，季度与季集详情来自这些 catalog；poster/fanart 优先解析 sidecar 的真实 repo/path，再读取对应 media live branch。

## 本地预览

```sh
git clone --recurse-submodules https://github.com/zccrs/anifin-meta.git source
git -C source submodule foreach --quiet 'set -e; branch=$(git ls-remote --symref origin HEAD | head -n 1 | cut -f2 | cut -d/ -f3); git fetch --depth=1 origin "$branch"; git checkout --detach FETCH_HEAD'
node scripts/build-data.mjs source data/catalog.json
npx serve .
```

GitHub Pages 由 `.github/workflows/deploy.yml` 发布。
