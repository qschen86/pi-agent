# 手写字体：来源与许可

纪念卡上的标题、留言、小诗、打卡时间都用这里的七种手写 / 书法字体。
除小篆外都是 **SIL Open Font License 1.1**，可以随产物一起分发。

每个字体文件都是同一款字裁出来的两级子集（裁剪本身是 OFL 允许的修改，字形轮廓没动；
版权声明见下，随两级文件一起生效）：

| 文件 | 收字范围 | 用在哪 |
| --- | --- | --- |
| `<名字>-card.woff2` | 卡片固定文案 + 挑战岛界面用字（约 640 字） | 打卡弹层打开就预取，卡片第一版就用它 |
| `<名字>.woff2` | 上面这些 + GB2312 一级常用字（共约 3900 字） | 留言里出现第一级没有的字时才下载 |

缺字（GB2312 二级生僻字、小篆本身没有的字）时浏览器自动回退系统字体。

| 原始文件 | 字体 | 原名 / 作者 | 许可 | 上游 |
| --- | --- | --- | --- | --- |
| `kids.woff2` | 童趣手写 | ZCOOL KuaiLe（站酷快乐体） | SIL OFL 1.1 | https://github.com/googlefonts/zcool-kuaile |
| `kai.woff2` | 清秀楷书 | LXGW WenKai（霞鹜文楷） | SIL OFL 1.1 | https://github.com/lxgw/LxgwWenKai |
| `brush.woff2` | 毛笔书法 | Ma Shan Zheng（马善政毛笔楷书） | SIL OFL 1.1 | https://github.com/googlefonts/mashanzheng |
| `zhimang.woff2` | 行书 | Zhi Mang Xing（钟齐志莽行书） | SIL OFL 1.1 | https://github.com/googlefonts/zhimangxing |
| `cao.woff2` | 草书 | Liu Jian Mao Cao（六剪毛草） | SIL OFL 1.1 | https://github.com/googlefonts/liujianmaocao |
| `longcang.woff2` | 行草 | Long Cang（龙藏） | SIL OFL 1.1 | https://github.com/googlefonts/longcang |
| `zhuanshu.woff2` | 小篆 | Shuowen Seal（说文篆） | 字形：开元小篆 OFL 1.1 + 全字库说文解字 OGDL 1.0 | https://github.com/LiaBrio/seal-fonts |

> 「更多 → 纪念卡古代字体」里可勾选的随机池，只含后六种古代书法；童趣手写仅能手动选。
> 小篆只裁到 GB2312 里的 4665 个字（原字体缺篆形的字，如「卡」，会回退楷书）。

## 版权声明

- Copyright 2018 The ZCOOL KuaiLe Project Authors (https://github.com/googlefonts/zcool-kuaile)
- Copyright 2021-2025 LXGW (https://github.com/lxgw/LxgwWenKai)；Copyright 2020 The Klee Project Authors (https://github.com/fontworks-fonts/Klee)
- Copyright 2018 The MaShanZheng Project Authors (https://github.com/googlefonts/mashanzheng)
- Copyright 2018 The ZhiMangXing Project Authors (https://github.com/googlefonts/zhimangxing)
- Copyright 2018 The Liu Jian Mao Cao Project Authors (https://www.github.com/googlefonts/liujianmaocao)
- Copyright 2018 The LongCang Project Authors (https://github.com/googlefonts/longcang)
- 小篆（`zhuanshu.woff2`）字形来自：开元小篆（Copyright (c) 2026 Kaiyuan Small Seal Font Contributors，SIL OFL 1.1）与「說文篆 / Shuowen Seal」子集项目（https://github.com/LiaBrio/seal-fonts）；其中台湾字形部分依 OGDL 1.0 显名：
  數位發展部，CNS11643中文標準交換碼全字庫網站，https://www.cns11643.gov.tw
- 小篆字体内部保留原名「Shuowen Seal」；本项目只按 GB2312 再裁一次子集，未改动字形轮廓。

## 子集怎么生成的

```bash
python3 -m pip install --user fonttools brotli
python3 scripts/subset-challenge-fonts.py          # 两级子集 + js/font-cover.js 一起重新生成
python3 scripts/subset-challenge-fonts.py --from-tree   # 工作区字体已经是子集时（不推荐）
```

原始全量字体（GB2312 全部汉字）留在 git 历史里，脚本按 `FULL_FONT_REV` 取回再裁；
想加字扩字符集时改脚本里的字表再跑一遍，不要在工作区的子集上反复裁。
注意：`fonttools` 是仓库外的构建工具，跑脚本的机器需要装一次，`npm run test:changed` 不需要。
```

原字体文件不放进仓库；要换字体或扩字符集时按上面的步骤重新生成，再同步
`js/card.js` 里的 `FONTS` 列表（`family` 与 `styles.css` 的 `@font-face` 必须一致）。

## 许可全文（SIL Open Font License 1.1）

```text
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```
