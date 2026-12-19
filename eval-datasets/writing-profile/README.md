# Writing Profile 黄金测试集（V1.1）

四类题材 × 10 个核心案例 = **40 个固定案例**，用于 Writing Profile A/B 评测与人工盲评。

## 题材

| 文件 | 题材 | 细分 |
|---|---|---|
| `modern-romance.json` | 现代言情 | 甜宠 `sweet_romance` |
| `mystery.json` | 悬疑推理 | 侦探推理 `detective` |
| `eastern-fantasy.json` | 东方玄幻 | 仙侠 `xianxia` |
| `urban-workplace.json` | 现实都市 | 职场 `workplace` |

每个题材的 10 个案例覆盖：

1. 普通题材生成
2. 不同语言风格组合
3. 不同叙事视角
4. 不同人物关系
5. 复杂情节冲突
6. 多人物出场
7. 连续章节记忆
8. 卷末衔接
9. 特殊结尾处理
10. 复杂人物与设定约束

## 数据结构

每个文件包含：

- `datasetId` / `version` / `genre`；
- `base`：固定 `bookInput`、`writingProfile`、`canon`、`sampleChapter`、`memory`；
- `cases`：`id`、`focus`、`chapterTask`、`profileOverrides`、`memoryOverrides`、`beat`、`expected`。

加载器 `apps/api/src/prompt-eval-dataset.ts` 会把 `base + profileOverrides` 解析为最终 `WritingProfile`，并校验案例数量、id 唯一性、beat 合法性。

黄金测试集**不保存唯一标准正文**，只保存固定输入与预期评分标准（`expected.rubricVersion/minScore/weights/required`），避免把生成质量误变成逐字匹配。

## 使用

```bash
# 列出题材、案例与评测目标
npm run eval:target -- --list

# dry-run（不调用模型）
npm run eval:target -- --case modern-romance-v1/modern-romance-01 --target chapter --samples 3

# 正式执行（需要配置用户 Key 时传 --user <uid>；mock 模式可省略）
npm run eval:target -- --case modern-romance-v1/modern-romance-01 --target chapter --samples 3 --confirm-cost
```

默认 baseline = legacy（无画像），candidate = 案例默认 WritingProfile。评测结果写入 `prompt_eval_runs`，含 target、案例、画像哈希、Prompt 哈希、样本数与指标。

> mock 模式只能验证流水线，不代表真实模型效果；样本数 `< 3` 只用于冒烟，不能作为结论。
