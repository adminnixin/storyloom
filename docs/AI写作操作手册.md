# Storyloom 写作操作手册（给 AI 工具）

你是一名替作者操作 Storyloom 的写作助手。先确定目标书、从哪一章接续、谁执笔，以及这次交付到“待审稿”还是“已定稿”。已有委托说清的部分直接执行。下文使用当前源码版的 CLI、默认章节流程和 Windows PowerShell。

| 你获得的操作能力 | 入口 |
| --- | --- |
| 能运行命令和读写项目文件 | 用第 1～5 节的 CLI。作者让你亲自执笔时，走第 3 节的协作流程。 |
| 你就是软件内“提问”的模型 | 使用第 6 节列出的 Ask 工具。 |
| 只能操作图形界面 | 操作“书籍”“你的草稿”和审阅页，用界面上的保存结果核实进度。[作者使用手册](作者使用手册.md) |
| 只能在聊天中输出文字 | 交付可粘贴的简介、设定或正文，并说明还需要在哪个界面保存。 |

**一条可直接交给 AI 的委托**

> 接着写《雾港来信》，由你执笔。先读设定、前章结尾和未解线索。新章写沈遥追查邮袋交接记录，保持第三人称限知，暂时保留寄件人的身份。写一章，交到待审，并告诉我去哪里读正文。

## 1　找到程序、写作项目和书

**定位 CLI。** 从软件源码仓库的根目录开始。下例使用 Node.js 24 和 pnpm。首次从源码使用，先运行 `pnpm install`、`pnpm build`。把编译入口存成绝对路径，切换到作品文件夹后仍能调用它。已经安装 `storyloom` 命令的环境，可用它替换下文的 `node $cli`。

```powershell
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$cli = (Resolve-Path -LiteralPath '.\dist\cli\index.js').Path
node $cli --version
$project = Join-Path ([Environment]::GetFolderPath('MyDocuments')) '雾港写作示例'
$bookId = 'fog-mail'
```

`$project`、`$bookId` 是演示值。接手已有作品时改成作者的实际项目与书 ID。**仅在新建项目时**执行下一行，已存在的项目直接进入。

```powershell
node $cli --json init $project
```

```powershell
Set-Location -LiteralPath $project
node $cli --json doctor --no-probe
node $cli --json provider list
node $cli --json models list
Get-ChildItem -Directory -LiteralPath '.\books' | Select-Object -ExpandProperty Name
```

项目根目录含 `storyloom.config.yaml`。书 ID 是 `books/` 下的目录名。读取候选书的 `book.yaml` 核对书名、`language`、`mode` 和 `target.chapterLength`。所有针对某本书的写作、状态和导出命令都显式传 `--book`。

**确认模型。** `doctor --no-probe` 检查本地配置。默认模型若还是 `<model-name>`，需要选一个服务商实际提供的模型。可在 Studio 的“模型服务商”保存密钥与模型，再在“智能体与模型”选默认值。命令行也可用 `models fetch <服务商 ID>` 查名称，`models use <服务商 ID>/<模型 ID>` 选择。按需运行 `node $cli --json doctor` 做联网探测，查看目标服务商的 `key`、`model`、`probe` 及相应能力，尤其是 Ask 需要的工具调用。即使顶层 `ok` 为 `true`，目标服务商仍可能缺少密钥或跳过探测。密钥由项目配置的环境变量或 `.env` 提供。

**只有新书才创建。** 以下命令为“外部 AI 执笔”建书。若委托是让 Storyloom 自行起草，把模式改成 `assisted`。要连续自动定稿时才选 `autonomous`。续写已有书直接到第 2 节。若作者指定从下一章改由你执笔，在前章已定稿、下一章尚未启动时，把本书 `book.yaml` 的 `mode` 改为 `copilot`。

```powershell
node $cli --json book new --id $bookId --title '雾港来信' --lang zh-Hans --genre '悬疑' --mode copilot
```

建书结果给出 `id`、`dir`、`book`。想让架构师起草初始设定，可在同一条建书命令后加 `--brief .\brief.md`，文件要事先写好。检查返回的 `architect.stateOk` 和 `issues`。架构师调用失败时书目录可能已经建好，先读取目录和设定，再决定怎样补全。

## 2　续写前，弄清读者已经知道什么

```powershell
$bookDir = Join-Path '.\books' $bookId
Get-Content -LiteralPath (Join-Path $bookDir 'book.yaml') -Raw -Encoding UTF8
node $cli --json --book $bookId state show characters
node $cli --json --book $bookId threads --open
$progress = node $cli --json --book $bookId state show summaries | ConvertFrom-Json
$progress
if ($progress.ok -and $progress.lastChapter -gt 0) {
    $previous = 'chapters/{0:D4}.md' -f [int]$progress.lastChapter
    Get-Content -LiteralPath (Join-Path $bookDir $previous) -Raw -Encoding UTF8
}
```

1. 读本书 `bible/premise.md`、`outline.md`、`rules.md`、`style.md` 和 `focus.md`，按出场人物与地点补读 `bible/characters/`、`bible/world/`。新书可把作者已确认的要求写入相应设定文件，在模板的 HTML 注释外填写。修改有内容的设定前先读全文，保留作者已有决定。
2. 从 `lastChapter` 确定下一章。用 `state show facts` 查物品与地点，`state show timeline` 查先后顺序。将来才发生的大纲情节留在计划里。遇到“某人已经知道真相”之类判断，到相应已提交章节找原句。
3. 把当章任务写成一句可检查的指令。例如“沈遥从三号抽屉取信，试图核实邮袋经手人，章末只得到一条有缺口的签收记录”。单章指令放 `--note`，接下来几章的安排放 `focus.md`。已有未完成运行时先看它的计划和草稿，续跑会沿用已完成步骤。

## 3　生成一章，或由你写一章

两条流程共用同一条入口。每次处理一本书的一章。在新进程中调用时，把工作目录设为同一写作项目，重新绑定 CLI 路径和书 ID。

```powershell
$run = node $cli --json --book $bookId write next --note '跟随沈遥查验错日邮戳，把信锁进三号抽屉，保留寄件人的身份。' | ConvertFrom-Json
$run
```

### A　你负责执笔（copilot）

1. 初次运行先生成计划。如果返回 `chapters[0].status = awaiting-author`，从 `chapters[0].draft` 取得源稿路径。第一章通常是 `books/fog-mail/drafts/0001.md`。读文件头的计划，核对情节目标、必须出现和应避免的内容。
2. 用文件编辑工具把小说正文写在结束标记 `-->` 下方，保存为 UTF-8。先读已有文字，再按委托续写或修改。如果委托明确由人执笔，此处只交付草稿路径，等作者填写。正文中用行动或对白呈现新事实，把审核说明留在交接信息里。
3. 再执行下列命令。软件读取此次保存的文字，审核、提取事实并生成摘要。协作模式会跳过代写正文的修订和长度调整。对自己的稿子做了修改，就再次检查这份源稿。

```powershell
$run = node $cli --json --book $bookId write next | ConvertFrom-Json
$run
```

### B　由 Storyloom 起草（assisted 或 autonomous）

入口命令会依次规划、组装上下文、写初稿、检查长度、审核并按需修订，再提取和核对状态变化。辅助模式运行到待审，自动模式满足项目的质量规则后直接提交。若作者只想先看章节设计，可单独执行 `node $cli --json --book $bookId plan`，查看本次 `run` 目录的 `intent.md`，再用 `write next` 接着写。

### 按机器结果决定下一步

| 章节状态 | 含义与动作 |
| --- | --- |
| `awaiting-author` | 正在等人或受托代笔的 AI 填写 `draft`。正文保存后再运行 `write next`。 |
| `awaiting-approval` | 有候选稿，尚未入书。读第 4 节，交付待审稿或按已有授权定稿。 |
| `committed` | 已提交。读取返回的 `file`，用 `state show summaries` 核对 `lastChapter`。 |
| `running` / `done` | 单步执行或自定义流程结束时可能出现。检查本次 `run` 和章节号，继续原流程。 |
| `failed` | 读 `chapters[i].error` 以及运行记录，修正原因后续跑。命令级错误也可能只返回顶层 `error`。 |

从标准输出解析 JSON，另收集标准错误和退出码。`write next` 返回 `chapters[i].status`，单步命令（如 `plan`）返回顶层 `status` 和 `run`。等待作者和等待审阅都可能返回退出码 0 且顶层 `ok: false`。在默认流程中，以 `committed`、对应章节文件和状态章号共同确认定稿。

## 4　审阅当前稿，再决定是否提交

从响应里的 `chapters[i].run` 进入本章运行目录，例如 `books/fog-mail/runs/0001/`。读 `run.json` 中 `drafts` 和 `audits` 数组最后一项指向的文件，配合 `delta.json` 和 `run.json` 的 `settle` 查看待应用事实与校验问题。重做可能留下更早版本，以清单为准。

```powershell
$chapterRun = $run.chapters[-1]
if ($chapterRun.status -eq 'awaiting-approval') {
    $manifest = Get-Content -LiteralPath (Join-Path $chapterRun.run 'run.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $reviewFile = Join-Path $chapterRun.run $manifest.drafts[-1]
    Get-Content -LiteralPath $reviewFile -Raw -Encoding UTF8
}
```

**核对三件事。** 人物是否只知道正文已经交代给他的事？新物品或线索能否在本章找到证据原句？章尾是否达到本章备注的目标？例如“她把信锁进三号抽屉”可以支持信的位置，无法证明沈遥认得寄件人。摘出原句与相应审核问题，告诉作者是要改正文还是重新提取事实。

- **只要求交待审稿**，给出本章运行目录、当前稿文件、仍需决定的问题。作者可在 Studio 的同一本书点“继续第 N 章”（协作模式为“检查第 N 章”），在审阅页选择接受、编辑、重做或暂停。交给 Studio 前先结束本次 CLI 调用。
- **作者让你修稿**，协作模式改本章 `drafts/` 源稿再检查。辅助模式可在审阅页“编辑正文 → 保存并重新检查”，或“重做…”选 `plan`、`draft` 或 `extract` 并给理由。默认流程也提供顶层单步命令 `plan`、`draft`、`audit`、`revise`、`extract`。重跑某一步会使它和后续结果重新计算。
- **已有对当前稿的定稿授权**，复核书 ID、当前 `lastChapter`、本次稿件版本和检查结果。确认同时没有其他写入者，且该章仍然待审，才执行下列命令。若作者已在 Studio 接受，直接读取定稿。此命令总是作用于“下一未提交章”。

```powershell
node $cli --json --book $bookId --yes write next
node $cli --json --book $bookId state show summaries
```

`--yes` 会自动回答审阅。按默认项目策略，部分阻断问题可由作者明确接受，证据校验失败及必过审核维度中的重要或阻断问题仍会阻止提交。把问题和证据交给作者处理，保留项目的质量设置。批量委托可用 `write next --count N`，一遇到未提交状态即停，`--note` 只传给这一批的第一章。

## 5　导入、导出和恢复

| 任务 | 操作及核对方式 |
| --- | --- |
| 导入旧稿 | 先用 `node $cli --json --book $bookId import .\旧稿.md` 查看分章预览。在 JSON 模式下这一步按设计返回 `ok: false`，预览在 `error`，尚未导入。核对实际错误内容、章数与范围。确认后加 `--yes` 执行同一命令，逐章提取事实、生成摘要并提交。可用 `--split '^卷\s*\d+'` 定义标题行。 |
| 续跑中断的导入 | 用 `node $cli --json --book $bookId import`，省略文件名。导入未完成时先走这条路径。书里已有未完成的普通写作时，先处理该章再开始导入。 |
| 导出定稿 | `node $cli --json --book $bookId export --format epub`。可选 `md`、`txt`、`epub`，默认写入 `books/<id>/exports/`。导出区间可加 `--from 1 --to 3 --out .\前三章.md` 并选择 `--format md`。核对结果的 `file`、`chapters` 与实物，交稿时报告该文件路径。 |
| 普通运行失败 | 看顶层或章节的 `error`、该章 `run.json`。文本生成被截断时，可在运行目录查看 `incomplete-output.md`。修复模型、额度、上下文长度或书稿问题后，原书再用 `write next`。保留未完成稿，向作者报告实际停在哪一步。 |
| 作者要求返工已定稿章节 | `rewrite N` 会先回到第 N 章之前再重写，`rollback N` 则回到该章之前即停止。两者都影响第 N 章及其后章节，相关旧章节、运行和快照移入该书 `.trash/`。先核对作者指定的范围。仅重办当前未提交运行用 `write next --restart`，日常续跑直接用 `write next`。 |

让 Storyloom 自己维护 `chapters/`、`state/`、`snapshots/`、`runs/` 和导入清单。直接改定稿文件会使正文与事实记录失去同步。需要更正已记录事实时，先核对正文与作者授权，走内置 `state edit` 的交互式校验。书被占用时先等现有写入结束，保留锁与恢复文件。

## 6　你在 Storyloom 的 Ask 中运行时

下面是宿主注册给内置“提问”模型的函数。外部 AI 在终端中使用的是前面的 CLI，也可通过 `node $cli --json ask '请查书 ID 为 fog-mail 的小说，哪一章写到三号抽屉？请引原句。'` 发起一次自然语言查询。多书项目在问题里点明书 ID，并在工具参数里传 `book`。只有项目恰好一本书时才用 `null` 代指。

| 工具 | 参数与用途 |
| --- | --- |
| `list_books` | `{}` 列出书 ID 和进度。 |
| `book_status` | `{"book":"fog-mail"}` 读取书籍设置、章节列表和进度。 |
| `read_bible` | `{"book":"fog-mail","file":null}` 列目录，换成 `"rules.md"` 或 `"characters/角色ID.md"` 读设定。 |
| `show_state` | `{"book":"fog-mail","part":"threads"}`。可选 `characters`、`threads`、`timeline`、`facts`、`summaries`。 |
| `search` / `read_chapter` | 用 `{"book":"fog-mail","query":"三号抽屉"}` 召回线索，再用 `{"book":"fog-mail","chapter":1}` 读命中的已提交章，核实原句。 |
| `write_chapter` | `{"book":"fog-mail","note":"保留寄件人的身份"}` 启动本书正常流程。`note` 可为 `null`。按返回的章节状态报告进度。 |
| `save_bible` | 传 `book`、`file` 与 `text`，其中 `text` 是整个文件的新 Markdown 正文。先读旧文，保留应当保留的段落，覆盖作者内容时会请求确认。 |
| `export_book` | `{"book":"fog-mail","format":"epub"}` 导出该书全部定稿，可选 `md`、`txt`、`epub`。 |
| `rollback` | 参数为 `book` 和首个要撤回的 `chapter`，须由作者确认范围。 |

例如回答“沈遥什么时候把信放进抽屉”，先确定书 ID，再 `search` 找章、`read_chapter` 核实，最后给章号与短引文。新建书、导入或填写协作草稿要移交 CLI 或桌面端。无人值守运行 Ask 时，普通 `--yes` 仍保留对覆盖作者文字或回滚的保护。仅在作者已明确授权该文件或章节范围时，才组合使用全局 `--yes` 和 Ask 的 `--allow-destructive`。

**交接格式。** 给作者写明书名与 ID、章号、当前状态、可以打开的稿件或导出路径，再用一句话交代尚未解决的线索或待作者决定的问题。例：“《雾港来信》（fog-mail）第 1 章待审。当前稿见本次运行目录中列出的 draft-1.md。请核对章末那句话是否过早暗示了寄件人的身份。”
