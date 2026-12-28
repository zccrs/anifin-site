# Anifin Site

Anifin 动漫库的静态浏览站点，部署在 GitHub Pages。页面提供首页季度切换、评分 / 标题 / 集数排序、作品卡片和作品详情中的季集列表。

## 数据生成

GitHub Actions 每天 UTC 03:15 以及手动触发时，从 `zccrs/anifin-meta` 的 `master` 递归检出年度 meta 与 media 子仓，运行：

```sh
node scripts/build-data.mjs source data/catalog.json
```

脚本读取可用的汇总 catalog；没有汇总文件时则从各季度目录的 `tvshow.nfo` 和分集 NFO 生成数据。海报链接指向年度 `anifin-media-年份` 仓的固定 commit，避免静态页面访问动态代理。

## 本地预览

```sh
node scripts/build-data.mjs /path/to/anifin-meta data/catalog.json
npx serve .
```

GitHub Pages 由 `.github/workflows/deploy.yml` 发布。
