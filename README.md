# Anifin Site

Anifin 动漫库的静态浏览站点，部署在 GitHub Pages。页面提供首页季度切换、评分 / 标题 / 集数排序、作品卡片和作品详情中的季集列表。

## 数据生成

GitHub Actions 每天 UTC 03:15 以及手动触发时，从 `zccrs/anifin-meta` 的 `master` 读取年度仓列表，并把年度 meta 子仓更新到 `main`。构建优先直接读取每个 `anifin-meta-年份` 仓 `main` 分支的 `catalog.json.gz`；少数没有 catalog 的旧仓从更新后的年度 NFO 目录生成。海报 URL 使用对应 `anifin-media-年份/main/...`，图片会跟随 media 仓默认分支更新，不含固定 commit SHA。运行：

```sh
node scripts/build-data.mjs source data/catalog.json
```

脚本合并年度 main 分支 catalog，季度与季集详情来自这些 catalog；海报直接从年度 media 仓的 main 分支读取。

## 本地预览

```sh
git clone --recurse-submodules https://github.com/zccrs/anifin-meta.git source
git -C source submodule update --init --remote --recursive
node scripts/build-data.mjs source data/catalog.json
npx serve .
```

GitHub Pages 由 `.github/workflows/deploy.yml` 发布。
