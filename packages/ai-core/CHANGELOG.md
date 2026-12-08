# Журнал @shahimat/ai-core

Свежее сверху. Одна версия — список новых команд и проверок.

## 0.1.11

- `ai opencode roles sync|check`: проектные роли и правки поставляемых
  ролей в `.oc/roles.yml`; обёртки, расширяющие skills контракта v2.1;
  правка skills — только оркестратор; сообщение о проблеме пользователя
  передаётся делегированному субагенту.
- Зарегистрированные команды и скрипты CLI начинают proof run только в
  проекте, где каталог `.oc3/` уже есть; иначе выполняются run-only без
  записи (`no .oc3/ in project`). `artifactNamespacePresent` — публичный
  предикат.

## 0.1.10

- `ai opencode roles sync|check`: поставка и проверка ролей пресетов
  контракта v2.1 через реестр команд; `jsonc-parser` — runtime-зависимость
  для работы с JSONC-конфигурацией.

## 0.1.9

- Плоская `.oc3/`: runtime читает `.oc3/project.yml`, `data/`,
  `manuals/` и `conventions/` непосредственно под `.oc3/`, без `doc/`.
  `tree check` проверяет дерево по JSON Schema и расширениям манифеста;
  `context check` сверяет слои без упразднённого `index.yml`.
- Память: узлы стали каталогами ссылок с краткими описаниями;
  стартовый веер — только ссылки. Проверяются веса колец 0–9 и пустая
  оперативная память; добавлен бюджет summary, дефолтный стартовый бюджет — 24 КиБ.
- Полные schema-valid факты доступны через реальные `files/<sha256>/index.md`
  и bounded parts/pages; typed recursive prose сохраняет вложенность,
  Unicode, multiline, false/null и пустые значения. Weight 0 остаётся
  compact inline; logical node indexes — только каталоги. Схемы, веса,
  namespace, действующие бюджеты и seal ради materialization не меняются.
- Freshness проверяет весь expected file-set: missing/tamper/stale и
  неполные страницы дают отказ. Build идемпотентен, prune сохраняет pending;
  общий ensure перед role/native injection валидирует и восстанавливает
  память с записью под lease, без обещания atomic rename транзакции.
- Проектный `manifest.json` моделей: единый resolver для ролей и helper
  paths, `models list/set/apply/check`; применение без AI и без правки
  канона ролей. Без manifest сохраняется legacy `roles.models`.
- Durable knowledge inbox: enqueue, bounded pending и frozen batches;
  receipt не означает запись в канон. Exact-snapshot гейты связывают
  verify/review/close, accepted-cache и разрешение выбранных записей.
- Общий typed resolver execution artifacts ограничивает project outputs
  каталогом `.oc3/`; миграция сохраняет historical bytes/hashes и
  проверяемые legacy locators. `operator preflight/verify/ready` проверяют
  task packet и свежесть evidence; durable runtime не означает commit.
- `ai data check`: read-only проверка структур данных контракта v2.1 в
  `.oc/data/` — JSON Schema 2020-12 и соседние `$ref`, `index.yaml`,
  записи `*.yml` и секция `data` общего индекса; не требует `.oc3/`.
- Ordinary baseline: обновлён доверенный хэш корневого `package.json` и
  матрица стадий `npm run ci` в `ordinary-proof` после возврата репозитория на
  v2 — `prepublishOnly` снова проходит целиком.

## 0.1.8

- Память-граф: `ai memory build` собирает `.oc3/bundles/` — стартовый
  `index.md` (инлайн вес-0 фактов, веер узлов, каталог skills,
  заголовки goals через AST) и узлы `<sha12>/index.md` с рендерами
  фактов и рёбрами по весам из манифеста; build идемпотентен, стухшие
  каталоги удаляются; `ai memory check` — SHA входов, бюджеты
  старта/узла/NOTES, манифест по jsonschema; шаг `memory:check` вшит
  в ci.
- `runRole` вшивает память в роли: стартовый index в system prompt и
  узлы по маркерам брифа «память: <sha12>»; дубликаты срезаются,
  неизвестный узел — отказ с перечнем валидных.

## 0.1.7

- Канал итога роли доводит ответ до harness: конверт `{message, data}` и
  голый массив ответов батча разбираются из текста, итог берётся и из
  файла сессии `.ops/submit/<id>.json`; отказ называет причину и путь
  транскрипта.
- `expect judge --run` пишет транскрипты прогона судьи в
  `expectations/.judge/transcripts/` (каталог переопределяется env
  `HARNESS_EXPECT_TRANSCRIPT`).
- `--file -` не висит на молчащем stdin: терминал и пауза без данных —
  быстрая ошибка (таймаут — env `HARNESS_STDIN_TIMEOUT_S`, по умолчанию
  10 с); в `CommandArgs` — флаги `stale`, `days`, `forget`.

## 0.1.6

- Отказ от Claude Code как хоста: раннер ролей — opencode —
  `opencode run --format json --auto --agent <роль>`; полный журнал
  прогона пишется в транскрипт, итог роль возвращает инструментом
  `submit_result` oc3-плагина с валидацией по схеме протокола.
- Адаптер `opencode`: `adapters sync` генерирует
  `.opencode/agents/<роль>.md` из `.agents/agents` (описание, mode,
  tools, model); skills opencode читает нативно — копии в
  `.claude/skills/` больше не нужны.
- Удалено наследие Claude Code: раннер `claude -p` (`lib/claude.ts`),
  адаптер `claude-code` с генерацией `CLAUDE.md` и
  `.claude/settings.json`, hooks-механика (`ai docs guard`, docs-guard,
  ops-brief) и ops-line (`statusLine`).
- Дефолт моделей ролей — `zai-coding-plan/glm-5.3-flash#max`.

## 0.1.5

- Модели ролей — любые из каталога OpenCode: `ROLE_MODEL_PATTERN`
  принимает `provider/model[#variant]` любого провайдера, включая
  бесплатные; закрытый список `ROLE_MODELS` снят, `parseAgent` и
  `roles check` проверяют формат, а не принадлежность семейству.
- `models set` пишет override в `context/project.yml` → `roles.models`:
  место, которое source-sync не трогает, — настройка переживает
  обновление контракта.
- `models apply`: применяет `roles.models` к `.agents/agents/` и
  `.opencode/agents/` — восстановление после source-sync.
- `models list` помечает override и расхождение с `roles.models`
  («прогони models apply»).

## 0.1.4

- `docs guard` пропускает установщика: пока есть маркер
  `.ops/locks/install`, правки `docs/`, `context/` и журнала разрешены.
- Охрана `CHANGELOG.md` — только корневой журнал проекта; пакетные
  журналы (`packages/*/CHANGELOG.md`) не охраняются.

## 0.1.3

- Семейство моделей ролей расширено провайдером `zai-coding-plan`:
  `models set`, `ROLE_MODELS`, `roles check` и схемы принимают и
  `zai`, и `zai-coding-plan`; дефолт — `zai-coding-plan/glm-5.3#max`,
  judge — `zai-coding-plan/glm-5.3-flash#low`.
- `models list` помечает провайдера: план (`zai-coding-plan`) и
  платный API (`zai`).
- Скан якорей ожиданий не заходит в установленные и производные
  каталоги `.agents` и `.opencode`: доказательства — только из канона.

## 0.1.2

- `models list` / `models set <role> <model>`: роли и их модели, override
  проекта с валидацией платного семейства `zai/glm-5.3` (`-flash`,
  `-flashx`; `#max|#high|#low`); правка синхронна в `.agents/agents/` и
  `.opencode/agents/`.
- Модели ролей: `zai/glm-5.3#max`, judge — `zai/glm-5.3-flashx#low`;
  `ROLE_MODELS` и проверки `roles check` — по новому семейству.
- Намерения `intents` принимают `kind: revise` с `target`, `was`, `why`:
  правка существующего знания без ручного ремонта дельты.
- `delta check --name`: правка знания без `revise` вне целей своей
  дельты — предупреждение, по своим целям — ошибка.
- `InputError`: неверный вход команды — короткая ошибка с ожидаемой
  формой, без полной справки.
- Hook `ops-line`: `statusLine` Claude Code с `ai ops line` и
  обновлением раз в 5 с; чужой `statusLine` — расхождение.

## 0.1.1

- Дельта, попавшая в коммит после сбоя сессии, закрывается: пункт
  засчитывается, если цель изменена в коммитах с появления дельты;
  `delta check` предупреждает о закоммиченной дельте.
- `delta check --name` и `delta close --name`: нарушения в чужих дельтах
  — предупреждение со списком файлов, а не провал.
- Дельта не прошла схему — ошибка схемы идёт первой, производные
  нарушения «без revise» по её целям свёрнуты в одну строку.
- peer `vitest` — `>=3`: проекты на vitest 3 ставятся без ERESOLVE.

## 0.1.0

- `delta close --name <дельта>` закрывает только эту дельту: чужая
  невыполненная больше не валит close. Принятые `revise` до коммита
  помнит `context/.delta/.accepted.json` — следующая сессия не падает
  «знание без revise». `target` с якорем `файл#поле` сверяется по файлу,
  пункт о файле внутри `context/.delta/` считается выполненным.

- Прогон роли прозрачен: журнал stream-json пишется в файл по мере
  работы, `onProgress` получает строки «роль X: шаг N — инструмент»,
  таймаут роли (по умолчанию 30 мин, `HARNESS_ROLE_TIMEOUT_MIN`)
  останавливает `claude -p` с понятной причиной вместо тихого ожидания.

- Роли: `askRole(root, name, task, { transcript, addDirs })` — полный
  stream-json прогона в файл журнала и доступ роли к каталогам вне
  проекта (`--add-dir`, копия репозитория job).
- Hook `ops-brief`: `adapters sync` при `hooks: [ops-brief]` ставит
  `ai ops brief` в `SessionStart` (`startup`, `resume`, `compact`).
- `CommandArgs`: `all`, `every`, `until`, `job`, `timeout` — опции
  рантайма `ops`.

- Пакет выделен из `@shahimat/harness`: команды (`index`, `adapters`,
  `changelog`, `context`, `delta`, `expect`, `secrets`, `outdated`,
  `role`), скрипты (`check`, `refresh`), механизм ожиданий
  (`@shahimat/ai-core/expect`) и роли (протокол, MCP-канал, запуск
  `claude -p`). CLI — `ai-core`; автоматы остались в
  `@shahimat/harness`.
- Конфиг проекта — `context/ai-core.yml` (было `context/harness.yml`);
  ключа `version` нет — версии пакетов в `package.json` проекта,
  `outdated` сверяет оттуда `@shahimat/ai-core` и `@shahimat/harness`.
- `docs guard` — hook `PreToolUse`: правка документации и генерируемых
  файлов в основной сессии — отказ с кодом 2; `adapters sync` ставит
  его в `.claude/settings.json` при `hooks: [docs-guard]`.
- Метка генерируемых файлов и заголовки индексов — «generated by
  ai-core …».
