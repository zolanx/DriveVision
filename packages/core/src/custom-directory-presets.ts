export interface CustomDirectoryPreset {
  id: "simple" | "restricted" | "complex";
  name: string;
  description: string;
  rules: string;
}

export const CUSTOM_DIRECTORY_PRESETS = [
  {
    id: "simple",
    name: "简单目录",
    description: "动画优先，其余按电影、电视剧归档。",
    rules: `动漫:
  genre_ids: "16"
电影:
  media_type: "movie"
电视剧:
  media_type: "tv"
`
  },
  {
    id: "restricted",
    name: "限制级目录",
    description: "先归档限制级，其余再按动画、电影、电视剧归档。",
    rules: `限制级:
  restricted: true
动漫:
  genre_ids: "16"
电影:
  media_type: "movie"
电视剧:
  media_type: "tv"
`
  },
  {
    id: "complex",
    name: "细分目录",
    description: "细分限制级、儿童、电影题材与剧集地区，并带兜底目录。",
    rules: `限制级:
  restricted: true
儿童:
  genre_ids: "10762"
电影:
  media_type: "movie"
  动画电影:
    genre_ids: "16"
  华语电影:
    original_language: "zh,cn,bo,za"
  外语电影:
电视剧:
  media_type: "tv"
  国漫:
    genre_ids: "16"
    country: "CN,TW,HK"
  日漫:
    genre_ids: "16"
    country: "JP"
  动漫:
    genre_ids: "16"
  纪录片:
    genre_ids: "99"
  综艺:
    genre_ids: "10764,10767"
  国产剧:
    country: "CN,TW,HK"
  欧美剧:
    country: "US,FR,GB,DE,ES,IT,NL,PT,RU,UK"
  日韩剧:
    country: "JP,KP,KR,TH,IN,SG"
  未分类:
`
  }
] as const satisfies readonly CustomDirectoryPreset[];
