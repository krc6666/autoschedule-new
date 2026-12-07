# 值机工具操作问答助手：接入方式与免费范围

研究日期：2026-12-01。仅核查当前仓库与官方公开文档，没有接入模型、部署函数、修改真实云数据库或使用私人凭据。网页定价可能变更；以下额度是本次读取页面的内容，不保证未来或特定账号始终相同。

## 结论

适合采用“网页聊天框 → Supabase Edge Function → 操作知识库与模型 API → 分步回答”。Edge Functions 可复用现有 Supabase 登录、保存模型密钥、控制次数、转发模型请求及流式返回，适合这项需求。它不自带免费大模型，也不会自动理解排班工具。

如果要求不产生模型费用，先试 Cloudflare Workers AI 免费计划中可用的文本模型，达到额度就停止模型回答，继续提供静态帮助或相关说明链接，不自动转付费。中文回答质量、网络稳定性和实际容量必须用本工具问题验证。Gemini 免费层可作候选，但需满足地区、账号与数据使用条件；DeepSeek 官方 API 是按量计费，不符合长期硬性零费用条件。

初版只回答如何操作，不读取人员和班表、不替用户保存或修改。回答依据与网页版本一致的操作知识，附功能位置与步骤；知识中没有的功能明确说明尚未支持或无法确认，不将“新功能怎么开发”说成现有按钮可以完成。

## 当前仓库的接入条件

- 已有 Supabase Auth、受保护的账号状态与班组权限；不需要另造登录体系。相关入口为 `src/infrastructure/supabase-config.ts`、`src/app/account-access.ts` 和 `supabase/config.toml`。
- 网页已有 GitHub Pages 发布流程，聊天请求可发送到 Supabase 服务端；模型私密凭据不能写入前端的 `VITE_*` 配置。
- 本次检查没有发现 `supabase/functions` 实现，也未发现已有模型聊天助手。因此是新增能力，不能把当前已有 Supabase 配置理解为已接好模型。
- `spec.md`、README 和现有页面可以提供知识来源，但完整开发规约、事故历史和整个仓库不宜逐轮全部送给模型。应整理经过核对的使用说明，再按问题挑选相关段落；初版不必先上向量数据库。

## Edge Functions 能负责什么

官方将 Edge Functions 定义为 Deno 兼容的 TypeScript 无服务器函数，明确列出调用外部 LLM API 的用途；支持保管环境变量、认证用户请求及 SSE 流式响应。[Supabase 功能说明](https://supabase.com/docs/guides/functions)、[认证](https://supabase.com/docs/guides/functions/auth)、[Secrets](https://supabase.com/docs/guides/functions/secrets)

| 本需求           | 合适的职责                                                       |
| ---------------- | ---------------------------------------------------------------- |
| 网页内连续对话   | 接收问题及有长度上限的近期对话，流式返回答案                     |
| 使用者与费用控制 | 校验真实用户身份，再检查当前服务器账号状态；按账号限制请求及并发 |
| 保护模型凭据     | 模型 API key 只放函数 Secrets，不发到浏览器                      |
| 回答本工具问题   | 在服务端提供已审查、与当前版本相符的操作知识                     |
| 免费额度耗尽     | 明确提示限额并降级静态帮助，不自动转到付费模型                   |

Auth JWT 有效不等于业务账号仍获批准。应逐次核对现有服务器账号状态；普通只读账号使用帮助无需取得修改权限。无需为了帮助问答开放管理员接口、业务表或跨组数据。官方同样提醒，服务角色客户端会绕过 RLS，不能无范围地读取共享表。[认证说明](https://supabase.com/docs/guides/functions/auth)

当前官方 Free 额度为 500,000 次函数调用，受套餐计费周期及其他资源配额约束。运行限制为 256MB 内存、免费 worker 最长150秒、实际 CPU 时间2秒（异步 I/O 等待不计该 CPU 时间），请求闲置超时150秒。这适合轻量检索和转发外部推理，不适合把完整 DeepSeek 模型放进函数本身运行。[定价](https://supabase.com/docs/guides/functions/pricing)、[套餐](https://supabase.com/pricing)、[运行限制](https://supabase.com/docs/guides/functions/limits)

## 网页版 DeepSeek 与模型 API

普通网页版是人登录后手动使用的聊天产品。正式嵌入自己的网页，需要有供程序调用的模型接口；本次未找到 DeepSeek 官方向第三方提供“免费网页版聊天组件”的集成合同，不能将嵌 iframe 或自动操纵网页会话当成熟接口。单独放一个跳转链接可以打开其网站，但不等于工具内助手，也不会自动带有本系统操作知识。

DeepSeek 官方开发入口要求申请 API key，以 `https://api.deepseek.com` 调用；官方说明支持流式。定价页面明确按输入、输出 tokens 从充值或赠送余额扣费，赠送余额不能视为永久免费。[首次 API 调用](https://api-docs.deepseek.com/)、[价格及扣费规则](https://api-docs.deepseek.com/quick_start/pricing)

## 免费 API 候选与限制

| 选项                       | 官方当前免费范围                                                                                              | 对本项目的判断                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Workers AI Free | 每日10,000 Neurons；00:00 UTC重置。不同模型、输入和输出消耗不同；Free超过额度后操作报错，要超额使用需付费计划 | 硬性零费用首选试用。选免费计划可用的文本模型；Supabase 可通过 REST 调用，不必再增加一个 Cloudflare Worker。先测试中文操作问题，不承诺模型质量或固定每日聊天次数 |
| Gemini API Free            | 部分文本模型有免费输入/输出，例如本次页面列有 Gemini 3.1 Flash-Lite 免费层；模型不同，限额不同                | 可作为备选。实际项目 RPM/TPM/RPD 以 AI Studio 为准，不把某个旧公开数字写死；账号可能需验证，地区和条款必须先核对                                                |
| DeepSeek 官方 API          | 按量计费，可能使用赠送余额                                                                                    | 若后续愿意接受少量费用可再评估；不应标成免费方案                                                                                                                |

Cloudflare 的 10,000 Neurons 是所有模型的算力消耗单位，不是10,000条对话。官方还明确部分模型需要付费支付方式，其中包括其当前若干 DeepSeek 模型，所以不能由“Workers AI有免费额度”推导“可免费用任意DeepSeek”。候选可先评估其未列入付费限制的 Qwen 等模型，以账号实际可调用结果为准。[Workers AI 价格](https://developers.cloudflare.com/workers-ai/platform/pricing/)、[REST 接入](https://developers.cloudflare.com/workers-ai/get-started/rest-api/)

Gemini 限额按项目而非单把 key 计算，达到任一额度会报限流；官方说明实际容量不保证。新加坡在当前支持地区中，中国大陆未列在该表；不能仅以“本机开代理能访问”为依据承诺账号和生产部署符合地区要求。[限额](https://ai.google.dev/gemini-api/docs/rate-limits)、[地区](https://ai.google.dev/gemini-api/docs/available-regions)

Gemini 免费层价格表的“用于改进产品”标为 Yes，因此首版即使使用免费模型也只发送操作文档、问题和必要短对话，不自动上传员工、排班、邮箱或账号资料。Cloudflare 官方承诺不将 Workers AI Customer Content 用于训练；标准无状态推理通常不在响应完成后保留输入输出，但状态功能、主动日志与安全法律例外另有规定。无论选哪家，都应避免记录完整私人聊天内容。[Gemini 定价](https://ai.google.dev/gemini-api/docs/pricing)、[Cloudflare 数据使用](https://developers.cloudflare.com/workers-ai/platform/data-usage/)

## 最小可验收范围

1. 回答“末班TR/AK如何交替”“在哪里设置人员资质”“如何申请与批准账号”等真实现有功能，给出准确页面路径、步骤和适用条件。
2. 回答引用对应操作知识段落；问及尚未开发的功能时说明不支持，不编造按钮或设置项。
3. 保留当前角色边界；帮助问答不调用排班、保存、导入、恢复或账号审批写接口。
4. 未登录、停用账号、频繁调用、上游限流和超时有明确处理；免费限额耗尽后不扣费、不无限重试，仍可查静态帮助。
5. 在实际 Supabase 函数区域和实际模型账号上测通网络、中文质量、耗用及多人并发；只有完成真实调用后才可报告生产可用。

## 尚未确认

尚未创建或读取模型 API key，没有核查用户 Cloudflare/Gemini 账号资格、实际剩余额度、可用模型、支付设置、生产地区路由和真实响应时延。以上是官方资料与当前仓库匹配的设计评估，不是已经完成的集成，也不保证永久免费或无限量。
