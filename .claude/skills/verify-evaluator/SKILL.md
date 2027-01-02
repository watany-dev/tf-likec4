---
name: verify-evaluator
description: Terraform の式の評価（src/core/evaluate.ts、functions.ts、types.ts、value.ts）や HCL の構文解析（hcl.ts）、plan の式の読み取り（plan.ts、source.ts）を変えたとき、本物の terraform console との差分テストと PBT で、誤った値を返さないことを確かめる。
---

# 式の評価を本物の Terraform と突き合わせる

## 何を守るか

- 性質: 評価器は、分からなければ不明としてよいが、Terraform と違う値を返してはならない。構文解析は、Terraform が読む式を同じ意味で読む（INV-25）。
- 誤ったときの影響: 誤った値は、違うリソースへの矢印、環境によって出たり消えたりする要素になる。不明なら、確度が下がるか警告が出るだけで済む。

手で考えた期待値では、書いた人の誤解も一緒にテストになる。期待値は本物の Terraform の実行結果から取る。

## このスキルを使うとき

`src/core/` の `hcl.ts`・`evaluate.ts`・`functions.ts`・`types.ts`・`value.ts` を変えるとき。`plan.ts`・`source.ts` は、plan と `.tf` のどちらの式を使うかを変えるときだけ。

## 実行

```sh
npx vp test run tests/evaluate.test.ts tests/values.test.ts tests/blocks.test.ts tests/hcl.test.ts tests/hcl.pbt.test.ts   # Terraform なし
npm run terraform-values:check -- 3000   # 要 Terraform 1.17.3。約5秒。FC_SEED で種を固定できる
```

- 固定した式は `tests/expressions.ts`。足したら `npm run terraform-values:update` で答えを `tests/terraform-values.json` に書き、差分を読む。答えを手で書かない。
- ランダムな式は `tests/random-expressions.ts` が作る。関数や構文を足したら、ここにも足す。

## 結果の読み方

`seed ...: 1955 the same, 111 left open, 0 different, 167 that Terraform cannot evaluate`

| 項目            | 意味                                                | 見るところ                                                       |
| --------------- | --------------------------------------------------- | ---------------------------------------------------------------- |
| the same        | 同じ値                                              | 大半がここに入る。急に減ったら評価器か式の作り方が弱くなっている |
| left open       | 評価器が不明とした                                  | 許す。増えたら、実装していない書き方が増えていないか見る         |
| different       | 違う値、または Terraform が値を返す式をエラーとした | 1つでも失敗。短い順に10件、両方の値を出す                        |
| cannot evaluate | Terraform がエラーにした                            | 許す。その式を評価器の結果は問わない                             |

different が出たら、式を `tests/expressions.ts` に足して再現し、評価器を直す。Terraform の答えのほうを正とし、式の作り方からその形を外して通さない。
すぐに正しく実装できない書き方は、不明を返すように直す。

## 範囲と上限

- リソースの属性や、適用してから分かる値を含む式は `terraform console` では比べられない。`tests/values.test.ts`・`tests/graph.test.ts` と INV-12 で検査する。
- ランダムな式は標本で、全部ではない。CI は毎回同じ種で3,000個を実行する。評価器を大きく変えたら、種を変えて何度か実行する。
- Terraform がエラーにする式に評価器が値を返すことは、少し残る（同じキーを2回書いた object の消える側だけがエラー、など）。差が出るのは、その式が `try` の中か、条件式の選ばれない側にあるときだけ。`coalesce(3, "", x)` のように、不明とした引数が Terraform ではエラーになる形が主で、2万個に0〜数個見つかる程度。
- plan の JSON の形は、Terraform のバージョンを上げたときに変わり得る。`npm run plan:check` で確認する。
