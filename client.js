/**
 * Browser half of `dsh-agents-hub`.
 *
 * Pure Orca-style Agent-first workflow aligned 1-to-1 with DSH's native design tokens:
 *   1. Top Agent Switcher (`conversation.hero.agentPreset` on new session &
 *      `conversation.session.header.actions` in active chat) — pick Codex, Kimi CLI,
 *      Pi, Antigravity, or DSH native modes in 1 click (with per-Agent model memory).
 *   2. Focused Model + Inline Effort Picker (`conversation.input.model`, priority -10)
 *      — shows ONLY the active Agent's models + search + inline 思考深度 bar (no duplicate tabs).
 *   3. Current-Agent Quota / DSH Balance Pill (`conversation.hero.options` &
 *      `conversation.composer.dock`) — displays ONLY the active CLI Agent's quota card,
 *      or DSH's live account balance when on DSH 原生模式.
 *   4. Agents Hub configuration in Plugins (`plugins.bundle.config`)
 *      — clean single-column DSH-native stacked cards for all CLI subscriptions & DSH balance.
 *   5. Sidebar Session Row Agent Icon (`sidebar.session.row.leading`).
 */
window.__ModuleLoader__.load({
  id: 'dsh-agents-hub',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    const BINDING_PROJECTION_KEY = 'cliAgentsBinding'
    const USAGE_PROJECTION_KEY = 'cliAgentsUsage'
    const MODEL_PROJECTION_KEY = 'modelSelection'
    const PRESET_PROJECTION_KEY = 'agentPreset'
    const PRESET_SELECTABLE_PROJECTION_KEY = 'agentPresetSelectable'
    const TEAM_PROJECTION_KEY = 'agentTeam'
    const TEAM_ICON_SLOT_KEY = 'conversation.input.model.teamIcon'
    const TEAM_PANE_SLOT_KEY = 'conversation.input.model.pane'
    const LAST_MODEL_STORAGE_KEY = 'dsh-cli-agents:last-model-by-agent:v1'

    const PICKER_WIDTH = 368
    const AGENT_MENU_WIDTH = 316
    const QUOTA_CARD_WIDTH = 324
    const POPOVER_GAP = 8
    const VIEWPORT_MARGIN = 12

    const EMPTY_DIR_STATE = Object.freeze({ status: 'idle', groups: [], current: null, pending: null })
    const EMPTY_SLOT_ENTRIES = Object.freeze([])
    const NOOP_SUBSCRIBE = () => () => {}

    const AGENTS = {
      codex: {
        id: 'codex',
        providerId: 'cli-codex',
        name: 'Codex',
        shortName: 'Codex',
        subtitle: 'OpenAI Codex 原生 CLI',
        billingType: 'subscription',
        accent: '#10a37f',
        order: 1,
      },
      kimi: {
        id: 'kimi',
        providerId: 'cli-kimi',
        name: 'Kimi CLI',
        shortName: 'Kimi',
        subtitle: 'Kimi Code 原生 CLI · 思维链',
        billingType: 'subscription',
        accent: '#3b82f6',
        order: 2,
      },
      pi: {
        id: 'pi',
        providerId: 'cli-pi',
        name: 'Pi',
        shortName: 'Pi',
        subtitle: 'Pi 原生 CLI · 多供应商',
        billingType: 'byok',
        accent: '#a855f7',
        order: 3,
      },
      agy: {
        id: 'agy',
        providerId: 'cli-agy',
        name: 'Antigravity',
        shortName: 'Agy',
        subtitle: 'Antigravity CLI · Gemini / Claude',
        billingType: 'subscription',
        accent: '#d97706',
        order: 4,
      },
      workbuddy: {
        id: 'workbuddy',
        providerId: 'cli-workbuddy',
        name: 'WorkBuddy',
        shortName: 'WorkBuddy',
        subtitle: '腾讯 WorkBuddy / CodeBuddy · 积分制',
        billingType: 'credits',
        accent: '#0052d9',
        order: 5,
      },
      minimax: {
        id: 'minimax',
        providerId: 'cli-minimax',
        name: 'MiniMax Code',
        shortName: 'MiniMax',
        subtitle: 'MiniMax Code ACP · M4 / 积分制',
        billingType: 'credits',
        accent: '#e11d48',
        order: 6,
      },
      qoder: {
        id: 'qoder',
        providerId: 'cli-qoder',
        name: 'Qoder',
        shortName: 'Qoder',
        subtitle: '阿里 Qoder CLI · 积分制',
        billingType: 'credits',
        accent: '#111827',
        order: 7,
      },
      zcode: {
        id: 'zcode',
        providerId: 'cli-zcode',
        name: 'ZCode',
        shortName: 'ZCode',
        subtitle: '智谱 ZCode CLI · GLM / 积分制',
        billingType: 'credits',
        accent: '#2563eb',
        order: 8,
      },
      claude: {
        id: 'claude',
        providerId: 'cli-claude',
        name: 'Claude Code',
        shortName: 'Claude',
        subtitle: 'Anthropic Claude Code CLI',
        billingType: 'subscription',
        accent: '#d97757',
        order: 9,
      },
      opencode: {
        id: 'opencode',
        providerId: 'cli-opencode',
        name: 'OpenCode',
        shortName: 'OpenCode',
        subtitle: 'OpenCode 原生 ACP · 多模型',
        billingType: 'byok',
        accent: '#1f1f1f',
        order: 10,
      },
      doubao: {
        id: 'doubao', providerId: 'cli-doubao', name: '豆包', shortName: '豆包',
        subtitle: '豆包 CLI · ACP', billingType: 'subscription', accent: '#3478f6', order: 11,
      },
      native: {
        id: 'native',
        providerId: null,
        name: 'DSH 原生',
        shortName: 'DSH',
        subtitle: 'DeepSeek Harness 内置循环',
        billingType: 'subscription',
        accent: 'var(--dsw-alias-state-business-primary, #4d6bfe)',
        order: 12,
      },
    }

    const CLI_RUNTIME_ORDER = ['codex', 'kimi', 'pi', 'agy', 'workbuddy', 'minimax', 'qoder', 'zcode', 'claude', 'opencode', 'doubao']

    const CLI_PROVIDER_TO_RUNTIME = {
      'cli-codex': 'codex',
      'cli-kimi': 'kimi',
      'cli-pi': 'pi',
      'cli-agy': 'agy',
      'cli-workbuddy': 'workbuddy',
      'cli-minimax': 'minimax',
      'cli-qoder': 'qoder',
      'cli-zcode': 'zcode',
      'cli-claude': 'claude',
      'cli-opencode': 'opencode',
      'cli-doubao': 'doubao',
    }

    const OFFICIAL_ICON_URLS = /* __OFFICIAL_ICONS_JSON__ */ {"qoderDark":"data:image/png;base64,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","qoderLight":"data:image/png;base64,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","agy":"data:image/png;base64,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","kimi":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAACXBIWXMAAPo/AAD6PwE/yhpxAAAKDElEQVRogdWaCXBURRrHX4Kr7uqWWrWHrkAMV0JCTkCOCIgEUbkSwhnAs8S1SlARwqIoKwKCQAiBEAhgRAiHwKKrgq5rrUrtJoPiFqyiuAUioiKC3Fdmun9b3+v3mDeTzBAOwe2qb97Me91f///f9/XXPd3PssIKECvifL8K6AqMB1YBHwJfaa1/1FofB/yAduRsi9tOdJwQnaLb6WOV06f0fVU4roglDPhIrfWXns4udtH2h8EwykOkXiTw9gMgE9hSi5VElOfehSalHVFOX9XefrTWmwVbrSQ84LsBhxyFLuBLWbSHEA62biEkPGFzs9b6gN1K6wA/v+KXDwdjay92N+Y3/YzBE4ZtkzsmXAKjnQeuq86p2AGrw+QsdSgNfmVE2kchMdoFfzXwhdv+XEBLp4EoSOVRQJl60Qhph7S3XS31XYzbgF8Lgduj14/cmYDytpDfR07CvmOw5wjsPwbHToWB0oZIbfqkfH0Q5vwLFm2EH4+HPvMU9062pbV+5mzDx7ako+KkHz7aDWU+GLse7nsF+i6B3CXQfyk8uBrG/w2W/hs+3xv0lNfayrnuOgAZs+DKJ+HyJ+GORXD0VE0SbhgJdvHAK96bdQHvAl+/DYa/Bt3LofN86FwGXcogewFkO1f5Lc/kmrMYxr0NH34dJKBcTwJFG+CyP0GDyXDjJPjlU/DqJ+aZWyfM2MvFAxtdbHUF/999ULDOWKjrQugm1wVwWxncOh9unRcUF7xdb6Gp1/MlmP6+CTUp1Y7pJr4L1zwDDZ+H+g6B17fWJOAx9gdCYKd7nzqAf287DFpmwN/5orG0AO1UCh1KNbfM1WQ5cosjHUs1nRwyQuCuctP+4bWw7YdgH0+9DdZI+NU4qDcW+iyBE/5ax4FL51PLWURFJeCCf+cLyH0ZepYbqwsgAWaDLtG0m6Np40hbj8h9ed5hrqazeGY+3L4QepTDPSth6/dGv4yluZWwYCOs+Q8cPhkRmHvrKxkDJ6IRcMFv3GUGZe/FJhQEhFhWgAnIm2drWhVrWs3SZBRpkqaba2u5V6xpM1vTvsTUE/AyHrqUQa+X4KE18I2zgKlDGvVi3WNFyz6usr1Hjbul0zsdy58GP9uAzCwSwIqk6YrWxYo+ixUtZ5nfmUXKJpE+U5P3smb7PjhyysR89gKjV77L5CWxfnoiiwQs+OigFW3wugTmV5lOer9kBqqEjcS4WN4Fnz5T0Xyaon2JYvO3pp1km7azDQkhk/CCYl5lENa2vSaUJCzzlpgQ9Xq9DuWUENDRwG/fD/c6uV3iXkJHBms7D/jUQkXqDEWDiYox63RIZnn8r4r6E5XtnSZTFTPeD3b3w1GjV0jIdfSbcKw64uRVW1FWxCeOgpc3GeuIlcTdrvUlllvO0qQVKpKnK5KmKW54TvHIWuPQasevMz9Q/GGCsknGP68Y8ao6rV9pY5yOpdBvqclu/9x5Vl7QtRJw2x6vhoI3oX+FyRgSPhL7MhjF+mLVlBkmdCQ8rp8Q4K5FBqDEsJTVWzS/fzZgh5EQGLBUhXho1BvQrsSkTEkSsoywMdQxjKwzTVj3r4KBFSbnd3bCR2LfDEpjfQHfdGqAGyYEuLk4wKETQR2+XYaAqWPGyE4ncVcHjP6sudBrMQxcBmPWedKnPk8CMmkNXWEI3OGJfyFgh49DoNlUReMpARpMDNBwUoDN3wZ7fnub5rfjAzZB8ZSQGFSh7CXCmHVGl6TT7i9C/nIYtsasibw4zpqAu+B69VPIXxaceaMRaPR8gJsmB7ju6QA9Xwywabfmve2aW+YYzzSZYryQUqhoPl3EzBMdS7UdmkJg8HJ4YBVs+e48CbgNV242SoXEmUJIPBA3yXjh2nF+rhnn59qnA/zu2QDxk4WAInGaGTMti5Q9sWXZywwztmSMDVkBD6w2k+YFIbBqiwmhIcvNijPaIG7qeEFCqOHEYDgJeLkvXpKBLNlIUq9ksfYlZo3kzsh3r4QH15glxQUJoTe2Ku5ZoRi6XNGrXNGlTNGxVNF+ToDWxQEyZwZIneEnaZqfhKl+mkzxEz+5mpsmVRM3yVwbTa6m6RQ/iS/4SZ7uJ63QT8uiAG2KA2SVBOhUquhapshdrLh3heKh1YpPvpNMpaj2K9QZWETxgObj7+DRdfDQazDwFei+BLLL4dZFkFUGbedBqxJInw2psyCpCBILIcEjzWdCchGkFkPGHGg9F9rNgw4LoLMsw8uh11IYvAoefh3GvgM/HDvPLOQ2XL9xO3dMrCR7oo+sZ3y0HOujRYGPpNFVJDxRRdORVTR+vIr4xyqJG1FJgxGV1B9eyY2OyPcGwytpOKKSuEcriX/M1G82sorEUVUkFfhIGeOj1VM+Ooz3kf2cj4GFPirW+/jL332seKuSrdtNPOkIbGoQcF32+c5vuSozH6tJT2KScrGa52Al9q5dmp+FRNKR4Eiz3liNehPbOAerfnfibvsj+w8djUiiBoGAMjPl+75PsJL6EZM2yFZoJfalXuYQ6mUMJiYtP6JYYRJzNpJupF5GPpdl5BObPojL0/PZsWtPiHG9wVJjMecS+GDTZ1jN+3J1m3uYtGAtbQePw4rrQUxSP2LT87FSB/6kEiPXlAFc3nIIX36zNxIBVWM5HUIgMY9r2t/HZzu+se8tXPsPru80DKtpjvHMRSDwi8wh7NgdkcCpGn9oTofQR1uxWvTHSu7P1a2GMqqwgv0Hj7DvwBF6PDIVK6GP7eJLREA7Y+JAjb+UIQSS+9uWjrmpJ1bjXsysWG8/K6pYj9Ukh9iM8FAadFEJIH8pw//UBwl8ZhMQJXkjC/l6zz6UUhQve4vrsu7HajGAmJS+WMl9sFrkGZHvqQMuJoGvamyrhIyBZn34TacHOXD4KBs+/py0vgV2RoppMQArOQer+zysgsNYI7/HGn0Ia9hmrLTBF4RETHQCIdsqIRtbISGUMsBOZ3F3DucKAd0s11YoqTQ2JY/YLhOIvW8DsXe/a679VtoZSsbG+Uq99EHEpA3kylZD2bH7+xACIRtb4VuLLoENQqBRL3uwWvE9sRLy7LRq/7YlD6tJD6z4rljxtxtp1A0rIddT59wlJrEPVtNcrkjux5c1PRDcWgSe9t50Z7vDR0/Qe8R0mvZ4lJS80STlPFFTckeR1KcgKLkFtdc7B2mRO4pGd41g2LMLThvVnYjDN3cjbq/7A4qjx09eUlG1r0aD2+uRDjjM7vGlOF0NLUrrcByhBxzOKU2BczNkUpOGl16IfsT0f3rI99HpQz7PMWtr95j1fA/7LsUxa72f6UE3YQfdB2scdNf2qoFzrB/pVQNXLtTrBtr7moETJm5/dXvVIMLLHk8AOzydXOyinatgOPPLHl4SHiKSYrOdV19WyAQNyKmVvBYjf5PEpbKffC6hJm2krejYo7WW3SDRLX1IX38GugiGcFze8j8ZQOexaImTEgAAAABJRU5ErkJggg==","workbuddy":"data:image/png;base64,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","zcode":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAYAAACM/rhtAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAT8SURBVFhH7ZdNaBxlGMdn3pnZ2ZndnY+dz11T04vJwUYrxUMDpjZNYmyhpXixB8UYMQWD5GIPFUxrUs0XuHqwEOxBFLH1kINFaS+CAcFDNMd83JLz7iFSZIXwyPPO7rrzzuxsIjE9mD/8mWHmeZ//b995Z96E4450JI7r6OjIe553wnWLp23f77M878Waz1qe1+95Xr/ruueajdfwXq2G1tu+f8Zxir2u6/YUi0WLzdm3XLdw2fX8B47nlx3PB9cvHIixl+P5FcfzHzq+/wqbuxcJtut92dzQdr0DdfMPtj3va47jJBaipWzH+YoOdNxDMWZZjvcNyxEry3Iv2p4PluPG2Im5Fuf91+GM5l33MssTUd52fsIBeds5VONM5i3nZ5YnpFyuaJl56w86yLIP17YDpmU9yvq+w3I1pDvOSdOysTBkHCwrCnAc19aabkBW0yPXmy1IKQrF5mC2btunWK6GDMPow0IjH3ZaUeDipUswOzcPs7NzMDMzG+vSp5/Bsyefgyc6jsFHH8/AzGy0Zm5uHt67dg1yug66mQ/lUEDdOstyNaTrVr+JxTiwyfirP799G9ppc3MT5HQavr9/n70V0jvj40AEMZKD2Vo+P8hyNaRp+SEs1A0zsBkceZ6HyRs3oFyuQLlcjnEF1tbXoVAswtjVqyxPSF/cuRMshXpGPcc0KSQysFwNaZo5jIWaYYSMj8P1fDjW2RnrJzuPgyhJ8PSJHqhW/2KZGlpfXwfdMCCtqBSMzaHZmpYEqA1jA1zorDPZHG0cZ0GUQEqlYHV1lWVqaHd3F17o66OzR+FiMuj1doBYmNP0fRlDPymVWKaQcIlgHT4NdnzdFLQdYFCsQXYPxjAMffn8BZYnpOXlZRBEERQ107I3XsdsNQlQpYAaZHN152qOvyZJKXBcF7a3t1mmhnZ2dqCrqxt4QgKYhH6YnQyoasNYiOutnZVMhs7evXvfsUwhjbw5SusQgu3BGmtUVU0CVIeD4mzgTBbUTO2YrZ3TezkaOjr6FssT0rd379I6fLRJ/Zr7tgXEYjWTSXAWOJ6Hp7q66ONrpa2tLbBsm6699j3/6d0O8CUsVFSV/urgWD8PnJJlIITQhZ+kwaEhOnvJ/cK9KWQSoKyqQ3SQEm/85mHoB5OTLE9I8/MLtA73cLZHolUVkIHlakiWM4PYNN4B3OneXvrRbaWVlRU6w1hLiBBrfPuj/QPLciKgPCCnFbrhh62AIAh0IeN21UrVapWuTfyk+IUC+H6MCwW63ckym5GGNGbLciLgOVqMg6llekylUnRGFhcXWaaQ3hgZAdu2YW1tDSqVSktfv/4+7cfm1M4TAfvxJQg5JdNmb4+NsTwhLS0t0Vne2Nhgb0VUKpVoz0gWBU0AFNPpMzhbuPHXjX+l4HFiYgKmb92CqampiG/e/BAMw4Cu7m5YWFiI3A95ehoGBgaACEIoB43ZOEksV0OSJJ2SECji4BG3M88HL8deTKEiORKIovg8y9WQqqq+KIqPRBELH4fFPxVFKbJcIQmC8IsoinQHYI+tfGB1gvAryxMRIeQ1XOyPw4SQEZYnToQQ8gN+bA/ZDzCbhWklg+f5H3EgfnT/S9MMnn/IcZzJQrQTTwgZ53n+N57nq/if3QEbe/5OCHkXlz4bvh9JkiT1CIJwnhDyKq5RQsjr/9I49oogCBckSXqG47gUG3ak/53+Bm1Pgqw0a8HcAAAAAElFTkSuQmCC","minimax":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAABdmlDQ1BJQ0MgUHJvZmlsZQAAeJx1kT1Lw1AUhp+2ilorDjqIOASs4lBBFMRR6+BSRGoFqy5t2rRCmoakRcRVcHEQHEQXvwb/ga6Cq4IgKIKIs6Nfi5R4rhUqYm+4OQ/vve/h5A34Y6ZecBvGoWCVnPhUVJtPLmhNzwQJ0UIvgZTu2hMzMzHqro9bfKreDKpe9e/9u1ozWVcHX7PwqG47JWGZhthKyVa8Kdyp51MZ4QPhiCMDCl8qPV3lJ8W5Kr8pdhLxSfCrnlruF6d/sZ53CsIDwuGCWdZ/5lFfEspac7NSu2X34BJniigaacosY1JiUKolmf3vG/r2TVMUjy5vm1UcceTIizcialm6ZqUaomflMVlVuf/N0zVGhqvdQ1FofPS81z5o2obKlud9Hnpe5QgCD3Bu1fxFyWnsXfStmhbeh/Z1OL2oaekdONuArns75aS+pYBsv2HAywm0JaHjGoKL1ax+zjm+g8Sa/KIr2N2DfrnfvvQFz9pn8xDC9T4AAA6qSURBVHiclZptrGVXWcd/z1r7nHvu29x5bW2p01BKNU1MoKXYarFTKBoV+CCZQYLhA6iNGkiIUQRNhpso4SVKRGIEbPggopkxBiOJrZbMUKqtDaJRZyIVqDglIzO9M/fO3Ldzzl7rMc96OWff26lxdrLu3vvsl/X/r+f/vKy1r3DdmwrH8SxLO/npt/VlwI9I5H7gVSgvx3FAlDmV/BCwgfA9hG8CX3fKV4PnaT4glyfvOaGeYxKuB01+/f9363bwcZ1ng7eI8jbgfnocwAMRCAWyvV1KJ/bHQbrHthZUeR7hy87zZ+H9/C0i9hQcV8eyxOsnYAAPIVxM3cMZhOUEB07gEvjjukCfh6XlV2h4eQI8TsAjgqIFtlNBJIMuvYjRElTVzIijQegXsoGv4/hE/HX5fCHRpL6PIxzBcRo4AgnbMes1k5XrYew/pm+NkQ/juYNNYEQoVB1S3tUZ+ckQdUgki9h5vlUTdaM6kwiZZZ6MgV/jN+Tp/xNMwWzjYY9nGI/pT0rgp9jiVoasSsvjccCfco4+PT7llHfpFjCkpcURcQlCfnoH/heRSE3ByZSE6zwj2YI6h0cJGllmjY9yiDvdHK8X4TCeNTxfDe+Qx/ODajYGTukPOscfoTxggjGQMgJzU73EM3GElxnulksEbRECzjSc5BML/kqi7l0CNd0q4GoRu+5TSMj3mb5caoEGzyBZ41nnuV2WcEY49vI9CE/qiIc5Jmft8GYJPCUDDnORIWO8Rhq2iG4bVYePQ5CrBAn45HxhontzxLQvNpyKvTv6eYSnljBHbqZWkAycWEk5VDyRGbyzdze02qOJPpFr2csM2/y39rnXeeHVsp/DmDSW7BEaImsoUTyeIYERUaxbnQLuHifwxRpF1ZhHJa+6lmfJ1AHogDdi6hNgsb6dBQbr1cALl+nhZT8zpgw5yGEfuduFJb4il/hz7XFWN+OHY+Qe9dwnnsuao4rpvKi1I5PSJiCrNQxYl0xXVlVK1ZmlXC6ystGv0ivWMeloNDk1nFHPq3Sb36HPWbnCySA8cc08ICf0C9Lj7W6FYPqP46lPJAmNyt5GuewTmSqdclz1XnSbAfpyMY80ddS1KbLy2c/T9XItNgT24WWd98dj8rFuPspd2gidxHEGda/m7czyeS4Q3DjrP446Tm0kCoGUIUIhci2ZVOcsYLLzKvgSiZoMOhbgRsI5cNkPJtdokoyihdoovJaflq9xShseJJjBatJSjjCnno/oEFWPTCJEzaB2N52RrZm2jLKd19YlsDOc5pNu5KG+qyqumzvycR7kPiKBj6c7jmTvy4o8nWqb6ALvln3cIi0Wb1yNEAlgp7NKZgKglgsVZwVV2mQQOuEzJS23M9FNtF+OJwORCXs2CcxxhC/xBkSiSSlDO0Lg37Wv8B7GKA2uajNpsRPDK6Gq0YnGC7ASBqe/VcJF79kPcovl3oRxp/NO37HTimpOLcL7pjHBIoyI+ss8IEu8Qq04aHAJSC9r0DRpetXdpAqgdGzXyz3dEa1gJyPfJe2nhKUz6tXiO5JfPvdsp2ce4kt6qzmyFUmZW4+fkUFiaGnMzjNoy35GwhytEJqAal48uvZM3ds7rFiz56rD2rvsHdp5j7NWCZWcMLnekV7xhcAe+q7HT2QLmHysMOpzv1itaPIpnSUSfYgzGYir5wbMjsu5te4zqcJsdgKfhMsucZ8BG4F6nu7pgu7WTdWi2VIPGgHLeTr7T3rTyHO7lQjSK2Gpk6xq1ky1mOboafpNeSF0sm5NWF3ddrQ8kZc9a/W0K6A7QC0uVgffAby+19KElTHCD+kJ9XYr41kOS5+BXk3xNkl3kjztxYWA6TINlJBqi9RxzQO7qtId9VAZtZrMEvAOQC3XQ2eE8+Shg3sa5kQtsSo3c4hDiYA6bpTZVCZHbfGTzjogaty20TcA3kbOEpvp2cqI3XVPLQ861eYkO1e5SKcKrb+XZyY5qAu+7nMFvNgbcbASWDRndT100ZxIYCzGJ9c3Nf/UyJDkMyrRqdZB3QKv9tcFXmQTd5bOeduVDyal+DWSYSpEzOKeRh3ziUAC5OCAhwMmk9LRKrlt2ciXl7px6dxDMFMWH6jFm0kpyaljvUkSrOe7CjrtnL9otK2vMk2aqKje1+YYYXdsNAp7BJnzMGNABRYFDglccbDawhWB1qKGtRoKI8RCovqCWaGbRXdsu37T7lSzo/sy2nlA7Pda/dZKMdJKn41MAC6kCYogjcDAQb/E4wUHSw4OukzgsoMVD61FIHPIWlIbiW6Z3UVS0NTpZgUz2arFpr8UsPW4jH6exluwF1XWxyNWMoEZvhO2GcWGvvlWX5BBlYz5g4N5B3sdHPKw1sALZpEAWwFCkVAKs51Z2g6AlVRnT2e+sINPOUmgY8c/4rR2YMx5+lxIBI4+xfmTd/Hc1gw/ICPUuZSDmLFoUyxhbexhvoXFAIda2AywGuBqhLUI2xGCZkkZkd25ZNK6ESt2SFbUu61Xg0k2SaSP05YzPChtg2rzFyIt39S/3+5zR7Tpo+BMSpZQTUoWbRIJD+MGhmMYeVgIsGRWiNkS64WI+YyRaWuCq0CvIR3t+ETFPqle64+dijaFV8vwjtN2b2MLRumdkS+ut7xrpMXCRT4Wmnsla1rcNyeeFRiF3LYDzAYYGqGYrbPtYFOzdVYjjI2IvaNON+sWO+GyE7KvlckrAZsr6watCo/arU2qhQzugMdHVzh3aY5b9sWsAgoJs4ZJykjY9DKUsDpy0HMwtOsxN7OYEZiLmeieCJfNKlaCRHC5t53eK2WwX2JRrGbs6AhuETe7xVc2j8i3bM0kldKcwnNYbF3i0ytzyNVAHGmeNSaT+Zx5+w3M9WG+l9tCD5Z6lhJzs+OlBvaUtr9HSpUva+Aml30q1Gq1mrbXqW7r3Lguu5SiMa0H9WCugVv7yO19ft/4PXA6T5/TClfan2OfRP7jtgEHbo8psbklc1wb0eITvoyi2a0tMhp29sOY23ab/WC7+MhGgCsRLhanN7m4a9VQZdBSxi45x/re7wiHFvGDLZ556FHuW7YblyVV9yYwTbPgw3JJv62/dWGBT9+wSphzMFDSIlmSrknKrFGl5aZtpjQDbFKy33p2XPZ23g9g71wLcElhs0St3QQMtMnPwraVNvOCLvSQPWaJyPuWlyUePaH+ZClci94kJBIneWT9tbxpZZE3LwxjHDjnZjVnZxsVKT6RsnEBaLpvfbaCgTWgMzb6Rsqk10LffMJnh7dsvy9mSwxNqpr3ad4usCSw4DNZy0c9R1xYwOkGH/3Lu+QfEviyrDIlUN3mmLT6n/rI95Q3WSfJGQ1kynfTKtGWd8wKNtoWJdo66navLyRKODUSo9iRmO0V9psFrFlJX6KTDY7vVAONoIMGNwsb/R6f3Z0fplHYVkGtzvsvfYP0+aIG5l4BcluD7G9yobdUTGqEZnQ6sUr1kAEpWdnAjM0vCthR/a0ku8m5FgKW/IoFqjyrj6dBkaj9GWfH52h5/R/cId86ruqWpfpAdmLlu3pQWr6AZ8HmBucbZK+FxgADKc1ebOCLlNL8o7M2ZJYwqwRLevZc2RtYAz0sBNoO8LZOmIovdCdhRsiLEzcmLO7n8HCVPzmq+rrqOVVCHsvG39F3s48bdIWxOHrmZN8lOVHStPlBHZVEoM7SOkRMQgbELGI1lIG20GmAEwmLXoVAtPusKi6W6M4luoRKavDjNdrFJe575XM8tHybPHZCy5RyEmQcb0zrQpY0S1J5QWGvObFZwkKpmVRz+LZm+q3g0+pCKdZijU4GTqegzdnTqBcLaLVCIVQ5pPPCpN5jzdlqdUwrEo+dKWsGZY6TbHfQvmJJ53ORJbPzMc0V0uhbNEmjH3OhV+bh4gRXp49prq6ZbJobFEA2yjba9TjYlxhN5ZILlUCHcJVY9ZNkzYhE5caE73SVUHVg4VJaj8/L6pMsb2XAxRKNzBJJRmXheLCYsNJuoY19rOo4YdJyIdCrsqpEIjozjx+3sLVBSB9SzKLFUvYOA51K9fJ7KmQFHSkvpB+PTGu+tBc4xUzCbGQmGrTdeYVLIVebay1xXZF2Eb+2zjMbm5yxhdeRomm1YpJaygKATMProJQkC7NI2OJphnzjwAF84wleUJOdlS0pzxTx2ztTqLV8EZCtQP5GdnpKwJKYRM9nWWOVAT2Uts6CbBS3FZ6LsNLSbvZwGw16+Sof+OCi/PB4hXs2rCDvIaNcCKZOJ0tFnZUNL4Q9g1RG/M3b9sh98xvcNdzkM4t78c4jJqv6SAWdAkBgLIs0a6v8c9jg0ePH1S3n5fVSStj3gRvlfzTwThqCLqRV+WBzTwKtBNr1iD6/RHM5cO7KBm/85B75yC9+TXu/eli2ro74ts0RtiOaQmXxn/otME3siwQsOQX4N1WV7ZsZHpuXh9dX+XnXY3OwhG8jcRhpR4HW9luBGBfprW9yceT5uc+8RsZ8KAGfrAeQvnjYl49b5K/1Kj9O5F90Ec8+Gt1LwxKNNOjqOieevci9f/V98uUHVJub7jZ/UVlXnl0H3YzodjfeFyJpElakYNNn4BsiopfBHT+lzTv3ySPrG9w/HPKEDHDe+ttDwwLNuIdb3+Tvrl7ldZ+7Q87WJLYzE9etfr45od7/GEc08BoNLInjea88Of5++Ve77aiqPykSal3y3ot6z9Ienpkb0c6Bn3V5Xt3vJDwLgKb/ceCKG/LKtyyykmdgohbTj1k9Bvzeiv7o1ph7N1sObCoXhmOe+sPb5B/tWhf8tQl0o9JLXUv/MjBdd6hk3ruin7xhP+9xVwjzeWFAZlxa+02L0t7h9s4gq9v8wltn5Y+7oCfgnMRrz4lVPgTSBf/SBPIT3bWyusVrElOVo+DuBL1ymU/tm+eXFi3aDHMROGhg3liMGY5bfvNn5+R3d4Ons5lV7zw67ffsSbRWn7u3lyZwvZtqnhGK6AfX9M2LPX55oNwzG1kYNKzMeJ6IYz7xjnl55sQJ9ceu899qXmr7X1u88PD+krEuAAAAAElFTkSuQmCC"} /* __END_OFFICIAL_ICONS__ */

    const PRESET_ZH_LABELS = {
      ptc: { name: '智能体模式', desc: '编写代码、撰写文档、分析数据，支持程序化工具调用' },
      chat: { name: '聊天模式', desc: '轻量问答与联网搜索，不读写本地文件或执行命令' },
      standard: { name: '传统模式', desc: '直接逐步调用工具（原标准模式）' },
      minimal: { name: '极简模式', desc: '最小化系统提示词与工具' },
      cordis: { name: '传统模式', desc: '历史会话已归并至传统模式' },
    }

    const CURRENCY_SYMBOLS = { CNY: '¥', USD: '$' }

    function runtimeFromProvider(providerId) {
      if (typeof providerId !== 'string') return null
      return CLI_PROVIDER_TO_RUNTIME[providerId] ?? null
    }

    function runtimeFromModelProjection(modelSel) {
      if (!modelSel || typeof modelSel !== 'object') return null
      const provider = typeof modelSel.provider === 'string'
        ? modelSel.provider
        : (typeof modelSel.next?.provider === 'string'
            ? modelSel.next.provider
            : (typeof modelSel.lastUsed?.provider === 'string' ? modelSel.lastUsed.provider : null))
      return runtimeFromProvider(provider)
    }

    function readLastModelMap() {
      try {
        const raw = window.localStorage?.getItem(LAST_MODEL_STORAGE_KEY)
        if (!raw) return {}
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }

    function saveLastModelForAgent(agentKey, selection) {
      if (!agentKey || !selection?.provider || !selection?.model) return
      try {
        const map = readLastModelMap()
        map[agentKey] = {
          provider: selection.provider,
          model: selection.model,
          ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
        }
        window.localStorage?.setItem(LAST_MODEL_STORAGE_KEY, JSON.stringify(map))
      } catch { /* ignore */ }
    }

    function formatWalletAmount(entry) {
      if (!entry || typeof entry !== 'object') return null
      const sym = CURRENCY_SYMBOLS[entry.currency] ?? (entry.currency ? `${entry.currency} ` : '¥')
      const raw = entry.balance ?? entry.amount
      if (raw === undefined || raw === null || raw === '') return null
      const num = Number(raw)
      return Number.isFinite(num) ? `${sym}${num.toFixed(2)}` : `${sym}${raw}`
    }

    // ------------------------------------------------------------------------
    // Crisp Brand SVG Icons (14px / 15px, theme-safe)
    // ------------------------------------------------------------------------

    const DEEPSEEK_FISH_PATH = 'M22.9168 1.43018C22.6713 1.31018 22.5658 1.53918 22.4223 1.65519C22.3733 1.69269 22.3318 1.74169 22.2903 1.78669C21.9317 2.1697 21.5127 2.42121 20.9657 2.39121C20.1657 2.34621 19.4827 2.59771 18.8787 3.20973C18.7502 2.45521 18.3236 2.0047 17.6746 1.71569C17.3351 1.56568 16.9916 1.41518 16.7536 1.08867C16.5876 0.856163 16.5421 0.597155 16.4591 0.341647C16.4061 0.187643 16.3536 0.0301382 16.1761 0.00363739C15.9836 -0.0263635 15.9081 0.135141 15.8326 0.270145C15.5306 0.822162 15.4136 1.43018 15.4251 2.0462C15.4516 3.43174 16.0366 4.53527 17.1991 5.3203C17.3311 5.4103 17.3651 5.5003 17.3236 5.63181C17.2441 5.90231 17.1501 6.16482 17.0671 6.43533C17.0141 6.60784 16.9351 6.64584 16.7501 6.57033C16.1121 6.30383 15.5611 5.90931 15.074 5.4328C14.2475 4.63328 13.5 3.75075 12.568 3.05973C12.349 2.89822 12.13 2.74822 11.9034 2.60522C10.9524 1.68169 12.028 0.923165 12.277 0.833162C12.5375 0.739159 12.3675 0.41615 11.5259 0.42015C10.6844 0.42365 9.91439 0.705658 8.93286 1.08117C8.78935 1.13767 8.63835 1.17867 8.48384 1.21267C7.59332 1.04367 6.66829 1.00617 5.70226 1.11517C3.88321 1.31768 2.43016 2.1777 1.36213 3.64575C0.0790928 5.4103 -0.222916 7.41536 0.146595 9.50642C0.535106 11.7105 1.66014 13.535 3.38869 14.9616C5.18125 16.4406 7.24581 17.1657 9.60138 17.0266C11.0319 16.9441 12.6245 16.7526 14.421 15.2321C14.874 15.4576 15.3496 15.5476 16.1381 15.6151C16.7456 15.6716 17.3306 15.5851 17.7836 15.4911C18.4931 15.3411 18.4441 14.6841 18.1876 14.5636C16.1081 13.595 16.5646 13.9891 16.1496 13.67C17.2061 12.42 18.8202 10.1979 19.3182 7.17235C19.3672 6.83834 19.4297 6.36783 19.4222 6.09732C19.4182 5.93231 19.4562 5.86831 19.6447 5.84931C20.1657 5.78931 20.6712 5.64681 21.1357 5.3913C22.4833 4.65528 23.0268 3.44624 23.1548 1.9972C23.1738 1.77569 23.1508 1.54668 22.9168 1.43018ZM11.1749 14.4736C9.15936 12.889 8.18184 12.3675 7.77832 12.39C7.40081 12.4125 7.46881 12.8445 7.55182 13.126C7.63882 13.404 7.75182 13.5955 7.91033 13.8396C8.01983 14.0011 8.09533 14.2411 7.80083 14.4216C7.15181 14.8231 6.02327 14.2866 5.97027 14.2601C4.65673 13.4865 3.5587 12.4655 2.78467 11.069C2.03715 9.72493 1.60314 8.28289 1.53164 6.74384C1.51264 6.37233 1.62214 6.24082 1.99215 6.17332C2.47916 6.08332 2.98118 6.06432 3.46769 6.13582C5.52476 6.43633 7.27581 7.35586 8.74385 8.8129C9.58188 9.64243 10.2159 10.634 10.8689 11.6025C11.5634 12.631 12.3105 13.611 13.262 14.4146C13.598 14.6961 13.866 14.9101 14.1225 15.0681C13.349 15.1546 12.058 15.1731 11.1749 14.4746L11.1749 14.4736ZM12.141 8.25988C12.141 8.09488 12.273 7.96338 12.439 7.96338C12.4765 7.96338 12.5105 7.97088 12.541 7.98188C12.5825 7.99688 12.6205 8.01938 12.6505 8.05338C12.7035 8.10588 12.7335 8.18088 12.7335 8.25988C12.7335 8.42489 12.6015 8.55639 12.4355 8.55639C12.2695 8.55639 12.141 8.42489 12.141 8.25988ZM15.1415 9.79893C14.949 9.87793 14.7565 9.94544 14.5715 9.95294C14.2845 9.96794 13.9715 9.85143 13.8015 9.70893C13.5375 9.48742 13.3485 9.36342 13.2695 8.97691C13.2355 8.8119 13.2545 8.55639 13.2845 8.40989C13.3525 8.09438 13.277 7.89187 13.0545 7.70787C12.8735 7.55786 12.643 7.51636 12.39 7.51636C12.2955 7.51636 12.209 7.47486 12.1445 7.44136C12.039 7.38886 11.9519 7.25735 12.035 7.09585C12.0615 7.04335 12.19 6.91584 12.22 6.89334C12.5635 6.69784 12.9595 6.76184 13.326 6.90834C13.6655 7.04735 13.9225 7.30236 14.292 7.66287C14.6695 8.09838 14.7375 8.21838 14.9525 8.54539C15.1225 8.8009 15.277 9.06341 15.3831 9.36392C15.4471 9.55142 15.3641 9.70493 15.1415 9.79893Z'
    const OPENAI_BLOSSOM_PATH = 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z'
    const CLAUDE_STARBURST_PATH = 'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z'

    function AgentIcon({ runtime, size = 15, colored = true, className = '' }) {
      const imgStyle = {
        width: size,
        height: size,
        flex: 'none',
        borderRadius: Math.max(3, Math.round(size * 0.22)),
        objectFit: 'contain',
        display: 'inline-block',
        verticalAlign: 'middle',
      }

      if (runtime === 'qoder' && (OFFICIAL_ICON_URLS.qoderLight || OFFICIAL_ICON_URLS.qoderDark)) {
        return h('span', { className: `ca-qoder-ico-wrap ${className}`.trim(), style: { width: size, height: size } },
          OFFICIAL_ICON_URLS.qoderLight
            ? h('img', { src: OFFICIAL_ICON_URLS.qoderLight, alt: '', className: 'ca-ico-img ca-ico-light', style: imgStyle, 'aria-hidden': 'true' })
            : null,
          OFFICIAL_ICON_URLS.qoderDark
            ? h('img', { src: OFFICIAL_ICON_URLS.qoderDark, alt: '', className: 'ca-ico-img ca-ico-dark', style: imgStyle, 'aria-hidden': 'true' })
            : null,
        )
      }

      if (OFFICIAL_ICON_URLS[runtime]) {
        return h('img', {
          src: OFFICIAL_ICON_URLS[runtime],
          alt: '',
          className: `ca-ico-img ${className}`.trim(),
          style: imgStyle,
          'aria-hidden': 'true',
        })
      }

      if (runtime === 'codex') {
        return h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'currentColor',
          className: `ca-icon ${className}`.trim(),
          'aria-hidden': 'true',
          focusable: 'false',
          style: { color: colored ? 'var(--dsw-alias-label-primary)' : 'currentColor', flex: 'none' },
        }, h('path', { d: OPENAI_BLOSSOM_PATH }))
      }

      if (runtime === 'claude') {
        return h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: colored ? '#D97757' : 'currentColor',
          className: `ca-icon ${className}`.trim(),
          'aria-hidden': 'true',
          focusable: 'false',
          style: { flex: 'none' },
        }, h('path', { d: CLAUDE_STARBURST_PATH }))
      }

      if (runtime === 'pi') {
        return h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 560 560',
          fill: 'currentColor',
          className: `ca-icon ${className}`.trim(),
          'aria-hidden': 'true',
          focusable: 'false',
          style: { color: colored ? 'var(--dsw-alias-label-primary)' : 'currentColor', flex: 'none' },
        },
          h('path', { d: 'M420 280H280V140H0V0H420V280Z' }),
          h('path', { d: 'M560 560H420V280H560V560Z' }),
          h('path', { d: 'M140 560H0V140H140V280H280V420H140V560Z' }),
        )
      }

      if (runtime === 'doubao') {
        return h('svg', { width: size, height: size, viewBox: '0 0 24 24', className: 'ca-icon', 'aria-hidden': true },
          h('rect', { width: 24, height: 24, rx: 8, fill: colored ? '#3778ed' : 'currentColor' }),
          h('path', { d: 'M5 6h14M7 9h10v5H7zM9 16l1 2m5-2-1 2M5 19h14', fill: 'none', stroke: 'white', strokeWidth: 1.6, strokeLinecap: 'round' }))
      }
      if (runtime === 'opencode') {
        return h('svg', {
          width: Math.max(12, Math.round(size * 0.84)),
          height: size,
          viewBox: '0 0 240 300',
          fill: 'none',
          className: `ca-icon ${className}`.trim(),
          'aria-hidden': 'true',
          focusable: 'false',
          style: { color: colored ? 'var(--dsw-alias-label-primary)' : 'currentColor', flex: 'none' },
        },
          h('path', { d: 'M180 240H60V120H180V240Z', fill: 'currentColor', opacity: 0.34 }),
          h('path', { d: 'M180 60H60V240H180V60ZM240 300H0V0H240V300Z', fill: 'currentColor' }),
        )
      }

      return h('svg', {
        width: size,
        height: Math.round((size * 17.04) / 23.16),
        viewBox: '0 0 23.16 17.04',
        fill: 'none',
        className: `ca-icon ${className}`.trim(),
        'aria-hidden': 'true',
        focusable: 'false',
        style: { color: colored ? 'var(--dsw-alias-state-business-primary, #4d6bfe)' : 'currentColor', flex: 'none' },
      }, h('path', { d: DEEPSEEK_FISH_PATH, fill: 'currentColor' }))
    }

    function GaugeNavIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
      },
        h('path', {
          d: 'M2.5 11.2a5.8 5.8 0 1 1 11 0',
          stroke: 'currentColor',
          strokeWidth: 1.35,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M8 9.2 10.8 6.4',
          stroke: 'currentColor',
          strokeWidth: 1.35,
          strokeLinecap: 'round',
        }),
        h('circle', { cx: 8, cy: 9.4, r: 1.1, fill: 'currentColor' }),
      )
    }

    function ChevronIcon({ open }) {
      return h('svg', {
        width: 12,
        height: 12,
        viewBox: '0 0 16 16',
        fill: 'none',
        className: `ca-chevron ${open ? 'ca-chevron-open' : ''}`,
        'aria-hidden': 'true',
      }, h('path', {
        d: 'M4.2 6.2 8 10l3.8-3.8',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    function CheckIcon() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
      }, h('path', {
        d: 'M3.4 8.3 6.5 11.4 12.6 4.8',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    function RefreshIcon({ spinning }) {
      return h('svg', {
        width: 13,
        height: 13,
        viewBox: '0 0 16 16',
        fill: 'none',
        className: spinning ? 'ca-spin' : '',
        'aria-hidden': 'true',
      }, h('path', {
        d: 'M13.2 8a5.2 5.2 0 1 1-1.3-3.45M13.2 2.9v2.6h-2.6',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    function CoinIcon({ size = 13 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        className: 'ca-icon',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 8, cy: 8, r: 6.1, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', {
          d: 'M8 4.4v7.2M9.8 6.1c0-.72-.78-1.2-1.8-1.2s-1.8.48-1.8 1.2c0 .78.75 1.05 1.8 1.25 1.05.2 1.8.52 1.8 1.3 0 .76-.78 1.25-1.8 1.25s-1.8-.48-1.8-1.2',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
        }),
      )
    }

    function SearchIcon() {
      return h('svg', {
        width: 13,
        height: 13,
        viewBox: '0 0 16 16',
        fill: 'none',
        className: 'ca-search-ico',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 7.2, cy: 7.2, r: 4.5, stroke: 'currentColor', strokeWidth: 1.4 }),
        h('path', { d: 'M10.7 10.7 13.7 13.7', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
      )
    }

    // ------------------------------------------------------------------------
    // Formatting & Viewport-Clamped Popover Helpers
    // ------------------------------------------------------------------------

    function quotaTone(remainingPercent) {
      if (typeof remainingPercent !== 'number' || !Number.isFinite(remainingPercent)) return 'neutral'
      if (remainingPercent >= 50) return 'ok'
      if (remainingPercent >= 20) return 'warn'
      return 'danger'
    }

    function formatResetCountdown(iso) {
      if (!iso) return ''
      const ts = Date.parse(iso)
      if (!Number.isFinite(ts)) return ''
      const diffMs = ts - Date.now()
      if (diffMs <= 60_000) return '即将重置'
      const totalMins = Math.floor(diffMs / 60_000)
      const days = Math.floor(totalMins / 1440)
      const hours = Math.floor((totalMins % 1440) / 60)
      const mins = totalMins % 60
      if (days > 0) return hours > 0 ? `${days}天${hours}小时后重置` : `${days}天后重置`
      if (hours > 0) return mins > 0 ? `${hours}小时${mins}分后重置` : `${hours}小时后重置`
      return `${mins}分钟后重置`
    }

    function formatUpdatedAge(ts) {
      if (!ts) return ''
      const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
      if (sec < 15) return '刚刚更新'
      if (sec < 60) return `${sec}秒前`
      const min = Math.floor(sec / 60)
      if (min < 60) return `${min}分钟前`
      return `${Math.floor(min / 60)}小时前`
    }

    function formatTokens(n) {
      const v = typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0
      if (v < 1000) return String(v)
      if (v < 1_000_000) {
        const k = Math.round((v / 1000) * 10) / 10
        return `${Number.isInteger(k) ? k : k.toFixed(1)}K`
      }
      const m = Math.round((v / 1_000_000) * 100) / 100
      return `${Number.isInteger(m) ? m : m.toFixed(2)}M`
    }

    function formatUsd(n) {
      const v = typeof n === 'number' && Number.isFinite(n) ? Math.max(0, n) : 0
      if (v <= 0) return '$0.00'
      if (v < 0.0001) return '<$0.0001'
      if (v < 0.01) return `$${v.toFixed(4)}`
      if (v < 1) return `$${v.toFixed(3)}`
      return `$${v.toFixed(2)}`
    }

    function formatCredits(n) {
      const v = typeof n === 'number' && Number.isFinite(n) ? Math.max(0, n) : 0
      if (v <= 0) return '0 积分'
      if (v >= 100) return `${Math.round(v).toLocaleString('en-US')} 积分`
      if (Number.isInteger(v)) return `${v} 积分`
      return `${Number(v.toFixed(2))} 积分`
    }

    function cacheHitPercent(bucket) {
      if (!bucket) return null
      const cr = Number(bucket.cacheReadTokens) || 0
      const denom = (Number(bucket.inputTokens) || 0) + cr + (Number(bucket.cacheWriteTokens) || 0)
      if (!(denom > 0)) return null
      return Math.round((cr / denom) * 100)
    }

    function worstRemaining(card) {
      if (!card || !Array.isArray(card.windows) || card.windows.length === 0) return null
      let min = 100
      for (const w of card.windows) {
        if (typeof w.remainingPercent === 'number' && w.remainingPercent < min) {
          min = w.remainingPercent
        }
      }
      return min
    }

    function compactQuotaSummary(card, { includePlan = true } = {}) {
      if (!card) return null
      const parts = []
      const shortTier = card.tier || (card.plan && card.plan !== card.name && !/^(积分制|未登录|BYOK)$/i.test(card.plan) ? card.plan : null)
      if (includePlan && shortTier) parts.push(shortTier)
      if (card.credits) parts.push(card.credits)
      if (Array.isArray(card.windows) && card.windows.length > 0) {
        const winBudget = card.credits ? 1 : 2
        for (const w of card.windows.slice(0, winBudget)) {
          parts.push(`${w.shortLabel || w.label} ${w.remainingPercent}%`)
        }
      }
      return parts.length > 0 ? parts.join(' · ') : null
    }

    function computePopoverStyle(anchorRect, panelWidth, align = 'right', prefer = 'top', maxCap = 520) {
      const vw = window.visualViewport?.width || window.innerWidth
      const vh = window.visualViewport?.height || window.innerHeight
      const width = Math.min(panelWidth, vw - VIEWPORT_MARGIN * 2)
      let left = align === 'left' ? anchorRect.left : anchorRect.right - width
      left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - width - VIEWPORT_MARGIN))

      const spaceAbove = Math.max(120, anchorRect.top - POPOVER_GAP - VIEWPORT_MARGIN)
      const spaceBelow = Math.max(120, vh - anchorRect.bottom - POPOVER_GAP - VIEWPORT_MARGIN)
      const openBelow = prefer === 'bottom'
        ? (spaceBelow >= 240 || spaceBelow >= spaceAbove)
        : (spaceAbove < 240 && spaceBelow > spaceAbove)

      if (openBelow) {
        return {
          width: `${width}px`,
          left: `${Math.round(left)}px`,
          top: `${Math.round(anchorRect.bottom + POPOVER_GAP)}px`,
          maxHeight: `${Math.round(Math.min(maxCap, spaceBelow))}px`,
        }
      }
      return {
        width: `${width}px`,
        left: `${Math.round(left)}px`,
        bottom: `${Math.round(vh - anchorRect.top + POPOVER_GAP)}px`,
        maxHeight: `${Math.round(Math.min(maxCap, spaceAbove))}px`,
      }
    }

    // Safe responsive hooks compatible with BOTH DSH `rc` (no uiResponsive prop)
    // and DSH `alpha` (standard `useMediaQuery` / `useMobile` props).
    const MOBILE_SHEET_QUERY = '(max-width: 640px)'
    function useFallbackMediaQuery(query) {
      const subscribe = React.useCallback((listener) => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
        const mq = window.matchMedia(query)
        if (typeof mq.addEventListener === 'function') {
          mq.addEventListener('change', listener)
          return () => mq.removeEventListener('change', listener)
        }
        return () => {}
      }, [query])
      const getSnapshot = React.useCallback(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
        return window.matchMedia(query).matches
      }, [query])
      return React.useSyncExternalStore(subscribe, getSnapshot, () => false)
    }

    function useNarrowSheet(useMediaQueryProp) {
      const fallback = useFallbackMediaQuery(MOBILE_SHEET_QUERY)
      if (typeof useMediaQueryProp === 'function') return Boolean(useMediaQueryProp(MOBILE_SHEET_QUERY))
      return fallback
    }

    function useTouchMobile(useMobileProp) {
      if (typeof useMobileProp === 'function') return Boolean(useMobileProp())
      if (typeof window === 'undefined') return false
      if (window.matchMedia?.('(pointer: coarse)')?.matches) return true
      return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')
    }

    function SheetCloseBtn({ onClick }) {
      return h('button', {
        type: 'button',
        className: 'ca-sheet-close',
        'aria-label': '关闭',
        onPointerDown: (e) => { e.stopPropagation() },
        onClick: (e) => {
          e.preventDefault()
          e.stopPropagation()
          if (typeof onClick === 'function') onClick(e)
        },
      }, '×')
    }

    function renderResponsivePopover({ open, isSheet, onClose, panelRef, className, desktopStyle, role, ariaLabel, sheetTitle, sheetIcon, children }) {
      if (!open) return null
      if (isSheet) {
        return ReactDOM.createPortal(
          h(React.Fragment, null,
            h('div', {
              className: 'ca-sheet-backdrop',
              'aria-hidden': 'true',
              onClick: () => { if (typeof onClose === 'function') onClose() },
            }),
            h('div', {
              ref: panelRef,
              className: `${className} ca-bottom-sheet`,
              role,
              'aria-label': ariaLabel,
            },
              h('div', { className: 'ca-sheet-handle', 'aria-hidden': 'true' }),
              sheetTitle ? h('div', { className: 'ca-sheet-top' },
                h('div', { className: 'ca-sheet-title-wrap' },
                  sheetIcon || null,
                  h('span', { className: 'ca-sheet-title' }, sheetTitle),
                ),
                h(SheetCloseBtn, { onClick: () => { if (typeof onClose === 'function') onClose() } }),
              ) : null,
              ...children,
            ),
          ),
          document.body,
        )
      }
      return ReactDOM.createPortal(
        h('div', {
          ref: panelRef,
          className,
          role,
          'aria-label': ariaLabel,
          style: desktopStyle,
        }, ...children),
        document.body,
      )
    }

    // ------------------------------------------------------------------------
    // Shared Reactive Stores (CLI Quotas, DSH Native Balance, Native Presets)
    // ------------------------------------------------------------------------

    function createQuotaStore(ctx) {
      let state = {
        status: 'idle',
        runtimes: [],
        byRuntime: {},
        updatedAt: 0,
        error: null,
      }
      const listeners = new Set()
      let inflight = null

      const emit = (next) => {
        state = next
        for (const fn of listeners) {
          try { fn() } catch { /* ignore */ }
        }
      }

      const load = async (force = false) => {
        if (inflight && !force) return inflight
        emit({ ...state, status: 'loading', error: null })
        const promise = Promise.resolve().then(async () => {
          try {
            const rpc = ctx.connection?.rpc
            if (!rpc || typeof rpc.call !== 'function') throw new Error('RPC 连接未就绪')
            const resp = await rpc.call('/api', 'cliAgents/quotas', { args: { force: Boolean(force) } })
            if (inflight !== promise) return
            if (!resp || resp.ok !== true) throw new Error(resp?.error?.message || '获取订阅额度失败')
            const val = resp.value || {}
            const runtimes = Array.isArray(val.runtimes) ? val.runtimes : []
            const byRuntime = {}
            for (const item of runtimes) {
              if (item?.runtime) byRuntime[item.runtime] = item
            }
            emit({
              status: 'ready',
              runtimes,
              byRuntime,
              updatedAt: val.updatedAt || Date.now(),
              error: null,
            })
          } catch (err) {
            if (inflight !== promise) return
            emit({
              ...state,
              status: state.runtimes.length > 0 ? 'ready' : 'error',
              error: err instanceof Error ? err.message : String(err),
            })
          } finally {
            if (inflight === promise) inflight = null
          }
        })
        inflight = promise
        return promise
      }

      return {
        getSnapshot: () => state,
        subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
        load,
      }
    }

    function createDshBalanceStore(ctx) {
      let state = {
        status: 'idle', // 'idle' | 'loading' | 'ready' | 'signed-out' | 'error'
        wallets: [],
        bonusWallets: [],
        primaryText: null,
        updatedAt: 0,
      }
      const listeners = new Set()
      let inflight = null

      const emit = (next) => {
        state = next
        for (const fn of listeners) {
          try { fn() } catch { /* ignore */ }
        }
      }

      const applyBalancePayload = (bal) => {
        if (!bal || bal.status !== 'ready') return false
        const wallets = Array.isArray(bal.value) ? bal.value : []
        const bonusWallets = Array.isArray(bal.bonusWallets) ? bal.bonusWallets : []
        const primary = wallets.find(w => w?.currency === 'CNY') || wallets[0] || bonusWallets[0]
        const primaryText = formatWalletAmount(primary)
        emit({
          status: 'ready',
          wallets,
          bonusWallets,
          primaryText,
          updatedAt: Date.now(),
        })
        return true
      }

      const syncFromAccountUi = () => {
        const accountUi = typeof ctx.get === 'function' ? ctx.get('accountUi') : undefined
        const snap = accountUi?.getSnapshot?.()
        if (!snap) return false
        if (snap.details?.balance?.status === 'ready') {
          return applyBalancePayload(snap.details.balance)
        }
        if (snap.view?.status && snap.view.status !== 'credential-stored') {
          emit({ status: 'signed-out', wallets: [], bonusWallets: [], primaryText: null, updatedAt: Date.now() })
          return true
        }
        return false
      }

      const load = async (force = false) => {
        if (!force && syncFromAccountUi() && state.status === 'ready') return
        if (inflight && !force) return inflight
        const remoteAccount = typeof ctx.get === 'function'
          ? (ctx.get('remote:account') ?? ctx.get('remote.account'))
          : undefined
        const accountUi = typeof ctx.get === 'function' ? ctx.get('accountUi') : undefined
        if (!remoteAccount || typeof remoteAccount.getBalance !== 'function') {
          syncFromAccountUi()
          return
        }
        emit({ ...state, status: 'loading' })
        const promise = (async () => {
          try {
            const locale = typeof ctx.get === 'function' ? ctx.get('locale')?.getSnapshot?.()?.active : 'zh'
            const meta = typeof accountUi?.clientMetadata === 'function'
              ? accountUi.clientMetadata(locale || 'zh')
              : { locale: locale || 'zh', platform: 'web' }
            const res = await remoteAccount.getBalance(meta)
            if (res && res.ok && res.value) {
              if (!applyBalancePayload(res.value)) {
                emit({ status: 'signed-out', wallets: [], bonusWallets: [], primaryText: null, updatedAt: Date.now() })
              }
            } else if (!syncFromAccountUi()) {
              emit({ ...state, status: 'signed-out', updatedAt: Date.now() })
            }
          } catch {
            if (!syncFromAccountUi()) {
              emit({ ...state, status: state.wallets.length > 0 ? 'ready' : 'error' })
            }
          } finally {
            if (inflight === promise) inflight = null
          }
        })()
        inflight = promise
        return promise
      }

      return {
        getSnapshot: () => state,
        subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
        syncFromAccountUi,
        load,
      }
    }

    function createUsageStore(ctx) {
      let state = {
        status: 'idle',
        totals: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 0, estimatedUsd: 0, requests: 0 },
        today: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 0, estimatedUsd: 0, requests: 0 },
        agents: [],
        routes: [],
        updatedAt: 0,
        error: null,
      }
      const listeners = new Set()
      let inflight = null

      const emit = (next) => {
        state = next
        for (const fn of listeners) {
          try { fn() } catch { /* ignore */ }
        }
      }

      const load = async () => {
        if (inflight) return inflight
        emit({ ...state, status: 'loading', error: null })
        const promise = (async () => {
          try {
            const rpc = ctx.connection?.rpc
            if (!rpc || typeof rpc.call !== 'function') throw new Error('RPC 连接未就绪')
            const resp = await rpc.call('/api', 'cliAgents/usage', { args: {} })
            if (!resp || resp.ok !== true) throw new Error(resp?.error?.message || '读取用量统计失败')
            const val = resp.value || {}
            emit({
              status: 'ready',
              totals: val.totals || state.totals,
              today: val.today || state.today,
              agents: Array.isArray(val.agents) ? val.agents : [],
              routes: Array.isArray(val.routes) ? val.routes : [],
              updatedAt: val.updatedAt || Date.now(),
              error: null,
            })
          } catch (err) {
            emit({
              ...state,
              status: 'error',
              error: err instanceof Error ? err.message : String(err),
            })
          } finally {
            if (inflight === promise) inflight = null
          }
        })()
        inflight = promise
        return promise
      }

      const reset = async () => {
        try {
          const rpc = ctx.connection?.rpc
          if (!rpc || typeof rpc.call !== 'function') return
          const resp = await rpc.call('/api', 'cliAgents/resetUsage', { args: {} })
          if (resp && resp.ok && resp.value) {
            const val = resp.value
            emit({
              status: 'ready',
              totals: val.totals || state.totals,
              today: val.today || state.today,
              agents: Array.isArray(val.agents) ? val.agents : [],
              routes: Array.isArray(val.routes) ? val.routes : [],
              updatedAt: val.updatedAt || Date.now(),
              error: null,
            })
          }
        } catch { /* ignore */ }
      }

      return {
        getSnapshot: () => state,
        subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
        load,
        reset,
      }
    }

    function createMcpToolsStore(ctx) {
      let state = {
        status: 'idle',
        bridgeEnabled: true,
        mcpServers: [],
        tools: [],
        totalTools: 0,
        pluginToolCount: 0,
        mcpToolCount: 0,
        updatedAt: 0,
      }
      const listeners = new Set()
      let inflight = null

      const emit = (next) => {
        state = next
        for (const fn of listeners) {
          try { fn() } catch { /* ignore */ }
        }
      }

      const load = async () => {
        if (inflight) return inflight
        const rpc = ctx.connection?.rpc
        if (!rpc || typeof rpc.call !== 'function') return state
        emit({ ...state, status: state.updatedAt ? state.status : 'loading' })
        inflight = (async () => {
          try {
            const resp = await rpc.call('/api', 'cliAgents/mcpTools', { args: {} })
            if (resp && resp.ok && resp.value) {
              const val = resp.value
              emit({
                status: 'ready',
                bridgeEnabled: val.bridgeEnabled !== false,
                mcpServers: Array.isArray(val.mcpServers) ? val.mcpServers : [],
                tools: Array.isArray(val.tools) ? val.tools : [],
                totalTools: Number(val.totalTools ?? 0),
                pluginToolCount: Number(val.pluginToolCount ?? 0),
                mcpToolCount: Number(val.mcpToolCount ?? 0),
                updatedAt: Date.now(),
              })
            }
          } catch { /* ignore */ }
          return state
        })().finally(() => { inflight = null })
        return inflight
      }

      return {
        getSnapshot: () => state,
        subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
        load,
      }
    }

    const FALLBACK_DSH_PERMISSIONS = [
      { id: 'read-only', label: '仅可查看', desc: '只读分析，禁止修改文件或执行写命令' },
      { id: 'workspace-write', label: '工作区内修改', desc: '允许修改当前工作区内的文件' },
      { id: 'danger-full-access', label: '完全权限', desc: '关闭沙箱限制，允许跨目录与完整命令权限', danger: true },
    ]

    function createPermissionStore(ctx) {
      let state = {
        status: 'idle',
        defaults: {},
        sessions: {},
        minimaxAdvisor: { default: 'follow-local', sessions: {} },
        modelOptions: {},
        localMinimaxAdvisor: { enabled: false, model: null },
        catalog: {},
        dshCatalog: FALLBACK_DSH_PERMISSIONS,
        saving: false,
        error: null,
        updatedAt: 0,
      }
      const listeners = new Set()
      let inflight = null

      const emit = (next) => {
        state = next
        for (const fn of listeners) {
          try { fn() } catch { /* ignore */ }
        }
      }

      const load = async () => {
        if (inflight) return inflight
        const rpc = ctx.connection?.rpc
        if (!rpc || typeof rpc.call !== 'function') return state
        emit({ ...state, status: state.updatedAt ? state.status : 'loading' })
        inflight = (async () => {
          try {
            const [permResp, dshResp] = await Promise.all([
              rpc.call('/api', 'cliAgents/permissions', { args: {} }).catch(() => null),
              rpc.call('/api', 'permissionPresets/catalog', { args: {} }).catch(() => null),
            ])
            let nextDsh = state.dshCatalog
            if (dshResp && dshResp.ok && Array.isArray(dshResp.value?.options) && dshResp.value.options.length > 0) {
              const zhMap = {
                'read-only': '仅可查看',
                'workspace-write': '工作区内修改',
                'danger-full-access': '完全权限',
                auto: '自动审查',
              }
              nextDsh = dshResp.value.options.map(opt => ({
                id: opt.value,
                label: zhMap[opt.value] || opt.name || opt.value,
                desc: opt.description || '',
                danger: opt.value === 'danger-full-access',
                badge: opt.value === 'auto' ? 'EXP' : null,
              }))
            }
            if (permResp && permResp.ok && permResp.value) {
              const val = permResp.value
              emit({
                status: 'ready',
                defaults: val.defaults || {},
                sessions: val.sessions || {},
                minimaxAdvisor: val.minimaxAdvisor || { default: 'follow-local', sessions: {} },
                modelOptions: val.modelOptions || {},
                localMinimaxAdvisor: val.localMinimaxAdvisor || { enabled: false, model: null },
                catalog: val.catalog || {},
                dshCatalog: nextDsh,
                saving: false,
                error: null,
                updatedAt: val.updatedAt || Date.now(),
              })
            } else {
              emit({ ...state, status: 'ready', dshCatalog: nextDsh })
            }
          } catch (err) {
            emit({ ...state, status: 'error', error: err instanceof Error ? err.message : String(err) })
          }
          return state
        })().finally(() => { inflight = null })
        return inflight
      }

      const setPermission = async ({ runtime, mode, scope = 'session', sessionId = '', sandbox = '', approvalPolicy = '' }) => {
        const rpc = ctx.connection?.rpc
        if (!rpc || typeof rpc.call !== 'function') return state
        emit({ ...state, saving: true, error: null })
        try {
          const resp = await rpc.call('/api', 'cliAgents/setPermission', {
            args: {
              runtime: String(runtime || ''),
              mode: String(mode || 'follow-dsh'),
              scope: scope === 'session' ? 'session' : 'default',
              sessionId: String(sessionId || ''),
              sandbox: String(sandbox || ''),
              approvalPolicy: String(approvalPolicy || ''),
            },
          })
          if (resp && resp.ok && resp.value) {
            const val = resp.value
            emit({
              ...state,
              status: 'ready',
              defaults: val.defaults || {},
              sessions: val.sessions || {},
              catalog: val.catalog || state.catalog,
              saving: false,
              error: null,
              updatedAt: val.updatedAt || Date.now(),
            })
          } else {
            emit({ ...state, saving: false, error: resp?.error?.message || '保存权限策略失败' })
          }
        } catch (err) {
          emit({ ...state, saving: false, error: err instanceof Error ? err.message : String(err) })
        }
        return state
      }

      const setModelOption = async (args) => {
        if (inflight) await inflight
        emit({ ...state, saving: true, error: null })
        try {
          const resp = await ctx.connection.rpc.call('/api', 'cliAgents/setModelOption', { args })
          if (!resp?.ok || !resp.value?.modelOptions) throw new Error(resp?.error?.message || '保存模型选项失败')
          emit({ ...state, saving: false, modelOptions: resp.value.modelOptions })
        } catch (err) {
          emit({ ...state, saving: false, error: String(err.message || err) })
        }
        return state
      }

      const setMinimaxAdvisor = async ({ advisor = 'follow-local', scope = 'session', sessionId = '' }) => {
        const rpc = ctx.connection?.rpc
        if (!rpc || typeof rpc.call !== 'function') return state
        emit({ ...state, saving: true, error: null })
        try {
          const resp = await rpc.call('/api', 'cliAgents/setMinimaxAdvisor', {
            args: {
              advisor: String(advisor || 'follow-local'),
              scope: scope === 'session' ? 'session' : 'default',
              sessionId: String(sessionId || ''),
            },
          })
          if (resp && resp.ok && resp.value) {
            const val = resp.value
            emit({
              ...state,
              status: 'ready',
              defaults: val.defaults || state.defaults,
              sessions: val.sessions || state.sessions,
              minimaxAdvisor: val.minimaxAdvisor || state.minimaxAdvisor,
              localMinimaxAdvisor: val.localMinimaxAdvisor || state.localMinimaxAdvisor,
              catalog: val.catalog || state.catalog,
              saving: false,
              error: null,
              updatedAt: val.updatedAt || Date.now(),
            })
          } else {
            emit({ ...state, saving: false, error: resp?.error?.message || '保存顾问模型失败' })
          }
        } catch (err) {
          emit({ ...state, saving: false, error: err instanceof Error ? err.message : String(err) })
        }
        return state
      }

      return {
        getSnapshot: () => state,
        subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
        load,
        setPermission,
        setModelOption,
        setMinimaxAdvisor,
      }
    }

    function createRuntimeStatusStore(ctx) {
      let state = {
        status: 'idle',
        runtimes: [],
        byId: {},
        savingId: null,
        error: null,
        updatedAt: 0,
      }
      const listeners = new Set()
      let inflight = null

      const emit = (next) => {
        state = next
        for (const fn of listeners) {
          try { fn() } catch { /* ignore */ }
        }
      }

      let checking
      const checkUpdates = (force = false) => {
        if (checking) return checking
        if (!force && state.updates && Date.now() - state.updates.checkedAt < 5 * 60_000) return
        const rpc = ctx.connection?.rpc
        if (!rpc?.call) return
        emit({ ...state, checking: true, checkError: null })
        checking = Promise.resolve().then(async () => {
          const response = await rpc.call('/api', 'cliAgents/cliUpdates', { args: { force } })
          if (!response?.ok || !response.value?.items) throw new Error('暂时无法检查 CLI 版本')
          emit({ ...state, updates: response.value, checking: false })
        }).catch(() => emit({ ...state, checking: false, checkError: '暂时无法检查 CLI 版本，请稍后重试。' }))
          .finally(() => { checking = null })
        return checking
      }

      const applyRuntimes = (list) => {
        const arr = Array.isArray(list) ? list : []
        const byId = {}
        for (const item of arr) {
          if (item && item.id) byId[item.id] = item
        }
        emit({
          ...state,
          status: 'ready',
          runtimes: arr,
          byId,
          savingId: null,
          error: null,
          updatedAt: Date.now(),
        })
      }

      const load = async () => {
        if (inflight) return inflight
        const rpc = ctx.connection?.rpc
        if (!rpc || typeof rpc.call !== 'function') return state
        emit({ ...state, status: state.updatedAt ? state.status : 'loading' })
        inflight = (async () => {
          try {
            const resp = await rpc.call('/api', 'cliAgents/status', { args: {} })
            if (resp && resp.ok && resp.value) applyRuntimes(resp.value.runtimes)
            else emit({ ...state, status: 'error', error: resp?.error?.message || '读取 Agent 状态失败' })
          } catch (err) {
            emit({ ...state, status: 'error', error: err instanceof Error ? err.message : String(err) })
          }
          return state
        })().finally(() => { inflight = null })
        return inflight
      }

      const setRuntimeConfig = async ({ runtime, enabled, command }) => {
        const rpc = ctx.connection?.rpc
        if (!rpc || typeof rpc.call !== 'function') return state
        emit({ ...state, savingId: runtime, error: null })
        try {
          const args = { runtime: String(runtime || '') }
          if (enabled !== undefined) args.enabled = enabled
          if (command !== undefined) args.command = command
          const resp = await rpc.call('/api', 'cliAgents/setRuntimeConfig', { args })
          if (resp && resp.ok && resp.value) applyRuntimes(resp.value.runtimes)
          else emit({ ...state, savingId: null, error: resp?.error?.message || '更新 Agent 接入配置失败' })
        } catch (err) {
          emit({ ...state, savingId: null, error: err instanceof Error ? err.message : String(err) })
        }
        return state
      }

      const rescan = async () => {
        const rpc = ctx.connection?.rpc
        if (!rpc || typeof rpc.call !== 'function') return state
        emit({ ...state, savingId: '__all__', error: null })
        try {
          const resp = await rpc.call('/api', 'cliAgents/rescanRuntimes', { args: {} })
          if (resp && resp.ok && resp.value) applyRuntimes(resp.value.runtimes)
          else emit({ ...state, savingId: null, error: resp?.error?.message || '重新扫描失败' })
        } catch (err) {
          emit({ ...state, savingId: null, error: err instanceof Error ? err.message : String(err) })
        }
        return state
      }

      return {
        getSnapshot: () => state,
        subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
        load,
        setRuntimeConfig,
        rescan,
        checkUpdates,
        async packages(args) {
          const method = args ? 'cliAgents/manageCli' : 'cliAgents/cliPackages'
          const resp = await ctx.connection.rpc.call('/api', method, { args: args || {} })
          if (!resp?.ok || !resp.value) throw new Error(resp?.error?.message || '无法读取 CLI 管理信息')
          return resp.value
        },
      }
    }

    function ShieldIcon({ size = 14 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        className: 'ca-icon',
        'aria-hidden': 'true',
      },
        h('path', {
          d: 'M8 1.6L13.2 3.7V7.7C13.2 11 10.9 13.5 8 14.5C5.1 13.5 2.8 11 2.8 7.7V3.7L8 1.6Z',
          stroke: 'currentColor',
          strokeWidth: '1.3',
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M5.8 8.1L7.3 9.6L10.3 6.6',
          stroke: 'currentColor',
          strokeWidth: '1.3',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function computeMappedPreview(runtime, dshPreset, planActive) {
      if (planActive) {
        if (runtime === 'codex') return { label: 'Plan 只读', flags: 'read-only · on-request' }
        if (runtime === 'kimi' || runtime === 'agy' || runtime === 'workbuddy' || runtime === 'minimax' || runtime === 'zcode' || runtime === 'claude' || runtime === 'opencode' || runtime === 'doubao') return { label: 'Plan 只读', flags: 'mode=plan' }
        if (runtime === 'qoder') return { label: 'Plan 只读', flags: '--permission-mode dont_ask' }
        if (runtime === 'pi') return { label: 'Plan 只读', flags: '--tools read,grep,find,ls' }
      }
      if (runtime === 'codex') {
        if (dshPreset === 'read-only') return { label: '只读', flags: 'read-only · on-request' }
        if (dshPreset === 'danger-full-access') return { label: '完全自动', flags: 'danger-full-access · never' }
        return { label: '工作区按需', flags: 'workspace-write · on-request' }
      }
      if (runtime === 'kimi') {
        if (dshPreset === 'read-only') return { label: '计划只读', flags: 'mode=plan' }
        if (dshPreset === 'danger-full-access') return { label: '全自动', flags: 'mode=auto' }
        return { label: '按需询问', flags: 'mode=yolo' }
      }
      if (runtime === 'agy') {
        if (dshPreset === 'read-only') return { label: '计划只读', flags: 'mode=plan' }
        if (dshPreset === 'danger-full-access') return { label: '全自动', flags: 'mode=auto' }
        return { label: '自动编辑', flags: 'mode=accept-edits' }
      }
      if (runtime === 'pi') {
        if (dshPreset === 'read-only') return { label: '只读工具', flags: '--tools read,grep,find,ls' }
        if (dshPreset === 'danger-full-access') return { label: '全自动', flags: 'all tools · auto' }
        return { label: '完整编码', flags: 'default tools' }
      }
      if (runtime === 'workbuddy') {
        if (dshPreset === 'read-only') return { label: '计划只读', flags: 'mode=plan' }
        if (dshPreset === 'danger-full-access') return { label: '跳过审批', flags: 'mode=bypassPermissions' }
        return { label: '自动编辑', flags: 'mode=acceptEdits' }
      }
      if (runtime === 'minimax') {
        if (dshPreset === 'read-only') return { label: '计划只读', flags: 'mode=plan' }
        if (dshPreset === 'danger-full-access') return { label: '全自动', flags: 'mode=default · auto' }
        return { label: '默认模式', flags: 'mode=default' }
      }
      if (runtime === 'qoder') {
        if (dshPreset === 'read-only') return { label: '静默安全', flags: '--permission-mode dont_ask' }
        if (dshPreset === 'danger-full-access') return { label: '跳过审批', flags: '--permission-mode bypass_permissions' }
        return { label: '自动编辑', flags: '--permission-mode accept_edits' }
      }
      if (runtime === 'zcode') {
        if (dshPreset === 'read-only') return { label: '计划只读', flags: '--mode plan' }
        if (dshPreset === 'danger-full-access') return { label: '全自动', flags: '--mode yolo' }
        return { label: '构建模式', flags: '--mode build' }
      }
      if (runtime === 'claude') {
        if (dshPreset === 'read-only') return { label: '计划只读', flags: '--permission-mode plan' }
        if (dshPreset === 'danger-full-access') return { label: '跳过审批', flags: '--permission-mode bypassPermissions' }
        return { label: '自动编辑', flags: '--permission-mode acceptEdits' }
      }
      if (runtime === 'doubao') {
        if (dshPreset === 'read-only') return { label: '计划模式', flags: 'mode=plan' }
        if (dshPreset === 'danger-full-access') return { label: '跳过审批', flags: 'mode=bypass_permissions' }
        return { label: '始终确认', flags: 'mode=default' }
      }
      if (runtime === 'opencode') {
        if (dshPreset === 'read-only') return { label: '计划只读', flags: 'mode=plan' }
        if (dshPreset === 'danger-full-access') return { label: '全自动', flags: 'mode=build · auto' }
        return { label: '构建询问', flags: 'mode=build' }
      }
      return { label: dshPreset || '工作区内修改', flags: '' }
    }

    function describeAgentPermission(runtime, override, catalogEntry, dshPreset, planActive) {
      const mode = override?.mode || 'follow-dsh'
      if (planActive && !['bypass', 'bypass_permissions', 'bypassPermissions'].includes(mode)) {
        const p = computeMappedPreview(runtime, dshPreset, true)
        return { shortLabel: p.label, flagsText: p.flags, isCustom: false, isFollow: mode === 'follow-dsh' }
      }
      if (mode === 'follow-dsh') {
        const p = computeMappedPreview(runtime, dshPreset, false)
        return { shortLabel: p.label, flagsText: p.flags, isCustom: false, isFollow: true }
      }
      if (runtime === 'codex' && mode === 'custom') {
        const sb = override?.sandbox || 'workspace-write'
        const ap = override?.approvalPolicy || 'on-request'
        const sbLabel = sb === 'read-only' ? '只读' : (sb === 'danger-full-access' ? '完全' : '工作区')
        const apLabel = ap === 'never' ? '永不问' : (ap === 'untrusted' ? '仅信任' : (ap === 'on-failure' ? '失败问' : '按需'))
        return { shortLabel: `${sbLabel}·${apLabel}`, flagsText: `${sb} · ${ap}`, isCustom: true, isFollow: false }
      }
      const presetObj = catalogEntry?.presets?.find(p => p.id === mode)
      if (presetObj) {
        return {
          shortLabel: presetObj.shortLabel || presetObj.label,
          flagsText: presetObj.flagsText || mode,
          isCustom: true,
          isFollow: false,
        }
      }
      const fallback = computeMappedPreview(runtime, dshPreset, false)
      return { shortLabel: fallback.label, flagsText: fallback.flags, isCustom: false, isFollow: true }
    }

    // ------------------------------------------------------------------------
    // Surface 2B: Agent-Aware Composer Permission Picker
    // (`conversation.input.permission`, priority -10)
    // ------------------------------------------------------------------------

    function AgentAwarePermissionPicker({ directory, loadModels, sessionId, locked, useProjection, permissionStore, ctx, useMediaQuery }) {
      const isSheet = useNarrowSheet(useMediaQuery)
      const permState = useStore(permissionStore)
      const modelSel = useProjection ? useProjection(MODEL_PROJECTION_KEY) : null
      const binding = useProjection ? useProjection(BINDING_PROJECTION_KEY) : null
      const dshPermProj = useProjection ? useProjection('permissions') : null
      const planProj = useProjection ? useProjection('plan') : null

      const [open, setOpen] = React.useState(false)
      const [scopeMode, setScopeMode] = React.useState('session') // 'session' | 'default'
      const [busyDsh, setBusyDsh] = React.useState(false)
      const triggerRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const [panelStyle, setPanelStyle] = React.useState(null)

      const dirState = useAgentDirectory(directory, loadModels)
      const activeRuntime = selectedRuntime(dirState, modelSel, binding) ?? 'native'
      const isCli = activeRuntime !== 'native'
      const agentInfo = AGENTS[activeRuntime] || AGENTS.native
      const dshPreset = dshPermProj?.currentValue || 'workspace-write'
      const planActive = planProj?.active === true

      const sessOverride = sessionId ? permState.sessions?.[sessionId]?.[activeRuntime] : null
      const defaultOverride = permState.defaults?.[activeRuntime] ?? null
      const effectiveOverride = sessOverride || defaultOverride || { mode: 'follow-dsh' }
      const runtimeCatalog = permState.catalog?.[activeRuntime] || null

      const dshOptionObj = permState.dshCatalog.find(o => o.id === dshPreset)
      const dshLabel = dshOptionObj?.label || (
        dshPreset === 'read-only' ? '仅可查看'
          : (dshPreset === 'danger-full-access' ? '完全权限'
              : (dshPreset === 'auto' ? '自动审查' : '工作区内修改'))
      )

      const cliSummary = isCli
        ? describeAgentPermission(activeRuntime, effectiveOverride, runtimeCatalog, dshPreset, planActive)
        : null

      const syncPosition = React.useCallback(() => {
        const el = triggerRef.current
        if (!el || typeof el.getBoundingClientRect !== 'function') return
        setPanelStyle(computePopoverStyle(el.getBoundingClientRect(), 348, 'left', 'top', 500))
      }, [])

      const toggleOpen = React.useCallback(() => {
        setOpen((prev) => {
          const next = !prev
          if (next) {
            const el = triggerRef.current
            if (el && typeof el.getBoundingClientRect === 'function') {
              setPanelStyle(computePopoverStyle(el.getBoundingClientRect(), 348, 'left', 'top', 500))
            }
          }
          return next
        })
      }, [])

      React.useEffect(() => {
        if (!open) return
        void permissionStore.load()
        syncPosition()
        const onPointerDown = (e) => {
          if (panelRef.current?.contains(e.target) || triggerRef.current?.contains(e.target)) return
          setOpen(false)
        }
        const onKeyDown = (e) => { if (e.key === 'Escape') setOpen(false) }
        window.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('keydown', onKeyDown, true)
        window.addEventListener('resize', syncPosition)
        window.addEventListener('scroll', syncPosition, true)
        return () => {
          window.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('keydown', onKeyDown, true)
          window.removeEventListener('resize', syncPosition)
          window.removeEventListener('scroll', syncPosition, true)
        }
      }, [open, permissionStore, syncPosition])

      const submitDshPreset = async (presetId) => {
        if (!sessionId || busyDsh) return
        setBusyDsh(true)
        try {
          const live = ctx.sessions?.binding?.(sessionId)?.session
          if (live && typeof live.command === 'function') {
            await live.command(`/permission ${presetId}`)
          }
        } catch { /* ignore */ } finally {
          setBusyDsh(false)
        }
      }

      const pickCliMode = async (modeId, extra = {}) => {
        await permissionStore.setPermission({
          runtime: activeRuntime,
          mode: modeId,
          scope: scopeMode,
          sessionId: sessionId || '',
          sandbox: extra.sandbox || '',
          approvalPolicy: extra.approvalPolicy || '',
        })
        if (modeId !== 'custom') setOpen(false)
      }

      const codexEffectiveSandbox = effectiveOverride.mode === 'custom'
        ? (effectiveOverride.sandbox || 'workspace-write')
        : (runtimeCatalog?.presets?.find(p => p.id === effectiveOverride.mode)?.sandbox
            || (dshPreset === 'read-only' ? 'read-only' : (dshPreset === 'danger-full-access' ? 'danger-full-access' : 'workspace-write')))
      const codexEffectiveApproval = effectiveOverride.mode === 'custom'
        ? (effectiveOverride.approvalPolicy || 'on-request')
        : (runtimeCatalog?.presets?.find(p => p.id === effectiveOverride.mode)?.approvalPolicy
            || (dshPreset === 'danger-full-access' ? 'never' : 'on-request'))

      const buttonText = isCli
        ? (cliSummary.isFollow ? `${dshLabel}` : `${agentInfo.shortName} · ${cliSummary.shortLabel}`)
        : dshLabel
      const buttonTitle = isCli
        ? `${agentInfo.name} 实际生效权限：${cliSummary.flagsText}（点击修改 ${agentInfo.name} 权限策略）`
        : `DSH 当前会话权限：${dshLabel}`

      const popoverOpen = Boolean(open && (isSheet || panelStyle))
      const popover = popoverOpen ? renderResponsivePopover({
        open: popoverOpen,
        isSheet,
        onClose: () => setOpen(false),
        panelRef,
        className: 'ca-perm-panel',
        desktopStyle: panelStyle,
        role: 'dialog',
        ariaLabel: isCli ? `${agentInfo.name} 权限设置` : 'DSH 会话权限设置',
        children: [
          h('div', { className: 'ca-perm-head' },
            h('div', { className: 'ca-perm-head-left' },
              h(AgentIcon, { runtime: activeRuntime, size: 14 }),
              h('span', { className: 'ca-perm-title' }, isCli ? `${agentInfo.name} 权限策略` : 'DSH 会话权限'),
            ),
            (isCli || isSheet)
              ? h('div', { className: 'ca-perm-head-right' },
                  isCli
                    ? h('div', { className: 'ca-scope-track', role: 'group', 'aria-label': '生效范围' },
                        h('button', {
                          type: 'button',
                          className: `ca-scope-btn ${scopeMode === 'session' ? 'ca-scope-btn-on' : ''}`,
                          onClick: () => setScopeMode('session'),
                        }, '本会话'),
                        h('button', {
                          type: 'button',
                          className: `ca-scope-btn ${scopeMode === 'default' ? 'ca-scope-btn-on' : ''}`,
                          onClick: () => setScopeMode('default'),
                        }, '全局默认'),
                      )
                    : null,
                  isSheet ? h(SheetCloseBtn, { onClick: () => setOpen(false) }) : null,
                )
              : null,
          ),

          isCli && runtimeCatalog
            ? h(React.Fragment, null,
                h('div', { className: 'ca-perm-list' },
                  runtimeCatalog.presets.map((p) => {
                    const selected = effectiveOverride.mode === p.id
                    const mappedPreview = p.id === 'follow-dsh'
                      ? computeMappedPreview(activeRuntime, dshPreset, planActive).flags
                      : p.flagsText
                    return h('button', {
                      key: p.id,
                      type: 'button',
                      disabled: permState.saving,
                      className: `ca-perm-opt ${selected ? 'ca-perm-opt-sel' : ''}`,
                      onClick: () => { void pickCliMode(p.id) },
                    },
                      h('div', { className: 'ca-perm-opt-copy' },
                        h('div', { className: 'ca-perm-opt-top' },
                          h('span', { className: `ca-perm-opt-name ${p.danger ? 'ca-perm-danger' : ''}` }, p.label),
                          mappedPreview
                            ? h('span', { className: 'ca-perm-flag' }, mappedPreview)
                            : null,
                        ),
                        h('span', { className: 'ca-perm-opt-desc' }, p.desc),
                      ),
                      selected ? h('span', { className: 'ca-row-check' }, h(CheckIcon)) : null,
                    )
                  }),
                ),

                // Codex native Sandbox x Approval Policy custom matrix
                runtimeCatalog.supportsCustomMatrix
                  ? h('div', { className: 'ca-perm-matrix' },
                      h('div', { className: 'ca-perm-matrix-row' },
                        h('span', { className: 'ca-perm-matrix-label' }, '沙箱'),
                        h('div', { className: 'ca-effort-pills' },
                          (runtimeCatalog.sandboxOptions || []).map(opt =>
                            h('button', {
                              key: opt.id,
                              type: 'button',
                              title: opt.desc,
                              className: `ca-effort-pill ${codexEffectiveSandbox === opt.id ? 'ca-effort-pill-on' : ''}`,
                              onClick: () => {
                                void pickCliMode('custom', {
                                  sandbox: opt.id,
                                  approvalPolicy: codexEffectiveApproval,
                                })
                              },
                            }, opt.label),
                          ),
                        ),
                      ),
                      h('div', { className: 'ca-perm-matrix-row' },
                        h('span', { className: 'ca-perm-matrix-label' }, '审批'),
                        h('div', { className: 'ca-effort-pills' },
                          (runtimeCatalog.approvalOptions || []).map(opt =>
                            h('button', {
                              key: opt.id,
                              type: 'button',
                              title: opt.desc,
                              className: `ca-effort-pill ${codexEffectiveApproval === opt.id ? 'ca-effort-pill-on' : ''}`,
                              onClick: () => {
                                void pickCliMode('custom', {
                                  sandbox: codexEffectiveSandbox,
                                  approvalPolicy: opt.id,
                                })
                              },
                            }, opt.label),
                          ),
                        ),
                      ),
                    )
                  : null,

                h('div', { className: 'ca-perm-foot' },
                  h('span', { className: 'ca-perm-foot-label' }, `DSH 基线：${dshLabel}`),
                  h('div', { className: 'ca-perm-dsh-quick' },
                    permState.dshCatalog.slice(0, 3).map(opt =>
                      h('button', {
                        key: opt.id,
                        type: 'button',
                        disabled: busyDsh,
                        className: `ca-perm-mini-btn ${dshPreset === opt.id ? 'ca-perm-mini-btn-on' : ''}`,
                        onClick: () => { void submitDshPreset(opt.id) },
                      }, opt.id === 'read-only' ? '只读' : (opt.id === 'danger-full-access' ? '完全' : '工作区')),
                    ),
                  ),
                ),
              )
            : h('div', { className: 'ca-perm-list' },
                permState.dshCatalog.map((opt) => {
                  const selected = dshPreset === opt.id
                  return h('button', {
                    key: opt.id,
                    type: 'button',
                    disabled: busyDsh,
                    className: `ca-perm-opt ${selected ? 'ca-perm-opt-sel' : ''}`,
                    onClick: async () => {
                      await submitDshPreset(opt.id)
                      setOpen(false)
                    },
                  },
                    h('div', { className: 'ca-perm-opt-copy' },
                      h('div', { className: 'ca-perm-opt-top' },
                        h('span', { className: `ca-perm-opt-name ${opt.danger ? 'ca-perm-danger' : ''}` }, opt.label),
                        opt.badge ? h('span', { className: 'ca-perm-flag' }, opt.badge) : null,
                      ),
                      opt.desc ? h('span', { className: 'ca-perm-opt-desc' }, opt.desc) : null,
                    ),
                    selected ? h('span', { className: 'ca-row-check' }, h(CheckIcon)) : null,
                  )
                }),
              ),
          permState.error ? h('div', { className: 'ca-err-bar' }, permState.error) : null,
        ],
      }) : null

      return h('span', { className: 'ca-perm-anchor', 'data-cli-agents-permission': '' },
        h('button', {
          ref: triggerRef,
          type: 'button',
          className: `ca-perm-trigger ${open ? 'ca-perm-trigger-open' : ''} ${isCli && cliSummary?.isCustom ? 'ca-perm-trigger-custom' : ''}`,
          disabled: Boolean(locked),
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          title: buttonTitle,
          onClick: toggleOpen,
        },
          h(ShieldIcon, { size: 15 }),
          h('span', { className: 'ca-perm-trigger-label' }, buttonText),
          h(ChevronIcon, { open }),
        ),
        popover,
      )
    }

    function createPresetStore(ctx) {
      let state = { status: 'idle', presets: [], unavailable: {}, defaultId: 'ptc' }
      const listeners = new Set()
      let inflight = null

      const emit = (next) => {
        state = next
        for (const fn of listeners) {
          try { fn() } catch { /* ignore */ }
        }
      }

      const load = async () => {
        if (inflight) return inflight
        const promise = (async () => {
          try {
            const remotePresets = typeof ctx.get === 'function'
              ? (ctx.get('remote:agentPresets') ?? ctx.get('remote.agentPresets'))
              : undefined
            let resp
            if (remotePresets && typeof remotePresets.list === 'function') {
              resp = await remotePresets.list()
            } else if (ctx.connection?.rpc) {
              resp = await ctx.connection.rpc.call('/api', 'agentPresets/list', { args: {} })
            }
            if (resp && resp.ok && resp.value) {
              const list = Array.isArray(resp.value.presets)
                ? resp.value.presets
                : (Array.isArray(resp.value) ? resp.value : [])
              const unavailable = resp.value.unavailable && typeof resp.value.unavailable === 'object'
                ? resp.value.unavailable
                : {}
              const def = list.find(p => p?.isDefault)?.id || list[0]?.id || 'ptc'
              emit({ status: 'ready', presets: list, unavailable, defaultId: def })
            }
          } catch { /* ignore */ }
          finally { inflight = null }
        })()
        inflight = promise
        return promise
      }

      const selectPreset = async (sessionId, presetId) => {
        if (!sessionId || !presetId) return { ok: true }
        try {
          const remotePresets = typeof ctx.get === 'function'
            ? (ctx.get('remote:agentPresets') ?? ctx.get('remote.agentPresets'))
            : undefined
          if (remotePresets && typeof remotePresets.select === 'function') {
            return await remotePresets.select(sessionId, presetId)
          }
          if (ctx.connection?.rpc) {
            return await ctx.connection.rpc.call('/api', 'agentPresets/select', { args: { sessionId, presetId } })
          }
        } catch (err) {
          return { ok: false, error: { message: err instanceof Error ? err.message : String(err) } }
        }
        return { ok: true }
      }

      return {
        getSnapshot: () => state,
        subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
        load,
        selectPreset,
      }
    }

    function useStore(store) {
      return React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
    }

    // The model directory includes the catalog default before the first selection event.
    function useAgentDirectory(directory, loadModels) {
      const state = React.useSyncExternalStore(
        React.useCallback(fn => directory ? directory.subscribe(fn) : NOOP_SUBSCRIBE(), [directory]),
        React.useCallback(() => directory?.getSnapshot() ?? EMPTY_DIR_STATE, [directory]),
        React.useCallback(() => directory?.getSnapshot() ?? EMPTY_DIR_STATE, [directory]),
      )
      React.useEffect(() => {
        if (directory && state.status === 'idle') loadModels?.()
      }, [directory, state.status, loadModels])
      return state
    }

    function selectedRuntime(directory, model, binding) {
      const provider = directory.current?.provider ?? model?.next?.provider ?? model?.provider ?? model?.lastUsed?.provider
      if (provider) return runtimeFromProvider(provider)
      return CLI_RUNTIME_ORDER.includes(binding?.activeRuntime) ? binding.activeRuntime : null
    }

    const MODEL_GATEWAY_AGENTS = new Set(['codex', 'claude', 'pi', 'opencode'])
    function dshRoute(id) {
      if (typeof id !== 'string' || !id.startsWith('dsh:')) return null
      try {
        const [provider, model] = id.slice(4).split('/').map(decodeURIComponent)
        return provider && model ? { provider, model } : null
      } catch { return null }
    }

    function resolveTargetModelForAgent(groups, agentKey, current, forceNative = false) {
      const targetGroups = groups.filter(g => (runtimeFromProvider(g.id) ?? 'native') === agentKey)
      if (targetGroups.length === 0) return null

      const carry = MODEL_GATEWAY_AGENTS.has(agentKey)
        && MODEL_GATEWAY_AGENTS.has(runtimeFromProvider(current?.provider)) && dshRoute(current?.model)
      const remembered = forceNative ? null : carry
        ? { ...current, provider: targetGroups[0].id }
        : readLastModelMap()[agentKey]
      if (remembered) {
        const g = targetGroups.find(item => item.id === remembered.provider)
        const m = g?.models?.find(item => item.id === remembered.model)
        if (g && m) {
          const effort = m.reasoning?.efforts?.some(e => e.id === remembered.reasoningEffort)
            ? remembered.reasoningEffort : m.reasoning?.defaultEffort
          return { provider: g.id, model: m.id, ...(effort && { reasoningEffort: effort }) }
        }
        if (MODEL_GATEWAY_AGENTS.has(agentKey) && dshRoute(remembered.model)) {
          return { unavailable: true }
        }
      }

      const firstGroup = targetGroups[0]
      const realModel = firstGroup.models.find(m => m.id !== 'default' && !dshRoute(m.id)) || firstGroup.models[0]
      if (!realModel) return null
      const defaultEffort = realModel.reasoning?.defaultEffort
      return {
        provider: firstGroup.id,
        model: realModel.id,
        ...(defaultEffort !== undefined ? { reasoningEffort: defaultEffort } : {}),
      }
    }

    function parseModelBillingBadges(description) {
      if (typeof description !== 'string' || !description) {
        return { cleanSubline: '', creditLabel: null, isFreeCredit: false, noCreditLabel: null, highUsageLabel: null }
      }
      let clean = description
      let creditLabel = null
      let isFreeCredit = false

      const mPrefix = /(?:^|[\s·(])x(\d+(?:\.\d+)?)(?:\s*credits?)?(?=$|[\s·),])/i.exec(clean)
      const mSuffix = !mPrefix
        ? /(?:^|[\s·(])(\d+(?:\.\d+)?)\s*(?:x\s*credits?|倍\s*积分?)(?=$|[\s·),])/i.exec(clean)
        : null
      const hit = mPrefix || mSuffix
      if (hit) {
        const val = Number(hit[1])
        isFreeCredit = Number.isFinite(val) && val === 0
        creditLabel = isFreeCredit ? '免费 x0' : `x${hit[1]} 积分`
        clean = clean.replace(hit[0], ' ')
      }

      let noCreditLabel = null
      if (/自定义\s*(?:API|模型)[（(]不扣积分[)）]/.test(clean)) {
        noCreditLabel = '不扣积分'
        clean = clean.replace(/自定义\s*(?:API|模型)[（(]不扣积分[)）]/g, ' ')
      }

      let highUsageLabel = null
      const highMatch = /(1M\s*上下文高消耗|支持\s*Fast\s*加速[（(]高消耗[)）])/.exec(clean)
      if (highMatch) {
        highUsageLabel = highMatch[1].includes('Fast') ? 'Fast 高消耗' : '1M 高消耗'
        clean = clean.replace(highMatch[0], ' ')
      }

      clean = clean
        .replace(/\s*·\s*·\s*/g, ' · ')
        .replace(/^[\s·]+|[\s·]+$/g, '')
        .trim()

      return { cleanSubline: clean, creditLabel, isFreeCredit, noCreditLabel, highUsageLabel }
    }

    function presetLabelFor(preset) {
      const id = preset?.id || 'ptc'
      const zh = PRESET_ZH_LABELS[id]
      if (zh && preset?.name === undefined) return zh
      return { name: preset?.name || zh?.name || id, desc: preset?.description || zh?.desc || 'DSH 原生模式' }
    }

    // ------------------------------------------------------------------------
    // Conversation history and follow-up status
    // ------------------------------------------------------------------------

    // Keep the original transcript. Fork at a completed boundary so no
    // queued prompt, partial tool call or later response travels into the child.
    async function rewindPoint(binding, messageId) {
      const snapshot = binding.session.getSnapshot()
      if (snapshot.running || snapshot.inbox?.hasUnsettled) throw new Error('请先等当前任务和待发消息处理完毕。')
      const locate = () => {
        const { entries, hasMore } = binding.eventSource.getSnapshot()
        const events = entries.filter(row => row.type === 'event').map(row => row.event)
        const at = events.findIndex(ev => ev.type === 'user/message' && ev.data.id === messageId)
        if (at < 0) throw new Error('没有找到这条消息，请刷新后重试。')
        const message = events[at].data
        const cut = events.slice(0, at).findLast(ev => ev.type === 'turn/end' || ev.type === 'step/end'
          || (ev.type === 'user/message' && ev.data.source?.kind === 'user'))
        if (!cut && hasMore) return null
        return {
          atSeq: cut?.seq,
          prompt: message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'),
          attachments: message.content.some(block => block.type === 'image' || block.type === 'file'),
        }
      }
      const point = locate()
      if (point) return point
      await binding.session.loadThrough(0)
      const loaded = locate()
      if (!loaded) throw new Error('较早的对话尚未载入，无法确认回退位置。')
      return loaded
    }

    async function rewind(scope, sessionId, messageId, canCreate) {
      const { sessions, uiWorkspace, conversation } = scope
      const binding = sessions.binding(sessionId)
      if (!binding) return
      const input = conversation.input.for(binding.ctx)
      try {
        const point = await rewindPoint(binding, messageId)
        if (point.atSeq === undefined && !canCreate) throw new Error('回退第一条消息需要新建会话权限。')
        const note = point.attachments ? '这条消息的附件需要重新添加。' : ''
        if (!window.confirm('回退到这条消息之前？\n\n将在新会话里保留之前的对话，并将这条消息的文字放回输入框。原会话和工作区文件都会保留。' + note)) return
        if (sessions.binding(sessionId) !== binding) return
        const live = binding.session.getSnapshot()
        if (live.running || live.inbox?.hasUnsettled) throw new Error('会话刚收到新任务，请稍后再回退。')
        if (point.atSeq === undefined) {
          uiWorkspace.startSession(undefined, { prompt: point.prompt, whenDraftExists: 'append' })
          return
        }
        const child = await uiWorkspace.forkSession(sessionId, undefined, { atSeq: point.atSeq })
        await sessions.using(child, { source: 'controllerOperation' }, async ref => {
          const target = await ref.ready
          const result = conversation.input.requestDraftInitialization(target, { prompt: point.prompt, whenDraftExists: 'keep' })
          uiWorkspace.openSession(child)
          if (result !== 'applied') conversation.input.for(target.ctx).notify('info', '已回退，已有草稿未被覆盖。')
        })
      } catch (error) {
        input.notify('error', error?.message || '回退失败，原会话已保留。')
      }
    }

    function RewindAction({ messageId, sessionId, scope, useAccess, useSession }) {
      const [busy, setBusy] = React.useState(false)
      const canFork = useAccess('session/fork')
      const canCreate = useAccess('session/create')
      const running = useSession(s => s.running || s.inbox?.hasUnsettled)
      if (!canFork || !messageId || !sessionId) return null
      return h('button', {
        type: 'button', className: 'ca-rewind-btn', disabled: busy || running,
        title: running ? '当前任务结束后可回退' : '回退到这条消息之前，保留原会话',
        'aria-label': '回退到这里', 'data-action-ongoing': busy || undefined,
        onClick: async e => {
          e.stopPropagation()
          if (busy || running) return
          setBusy(true)
          try { await rewind(scope, sessionId, messageId, canCreate) } finally { setBusy(false) }
        },
      }, h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M3 11a9 9 0 1 1 2.6 7M3 5v6h6M12 7v5l3 2' })))
    }

    function SteerNotice({ useSession, useProjection }) {
      const count = useSession(s => s.inbox?.steering?.length || 0)
      const binding = useProjection(BINDING_PROJECTION_KEY)
      const runtime = selectedRuntime(EMPTY_DIR_STATE, useProjection(MODEL_PROJECTION_KEY), binding)
      if (!count || !runtime || !AGENTS[runtime]) return null
      return h('div', { className: 'ca-steer-notice', role: 'status' },
        count + ' 条插话已排队 · ' + (runtime === 'codex' || runtime === 'pi' ? '等待当前助手接收' : '当前回复结束后续答'))
    }

    // Shared quota bars in the popover and plugin settings.
    function QuotaCardBody({ card }) {
      if (!card) return h('div', { className: 'ca-qcard-note' }, '正在读取额度…')
      const hasWindows = Array.isArray(card.windows) && card.windows.length > 0
      const hasCredits = Boolean(card.credits)

      const creditBlock = hasCredits
        ? h('div', { className: 'ca-credit-summary' },
            h('div', { className: 'ca-bal-row' },
              h('span', { className: 'ca-bal-label' }, '剩余积分'),
              h('span', { className: 'ca-bal-val' }, card.credits),
            ),
            card.creditDetail
              ? h('div', { className: 'ca-credit-detail' }, card.creditDetail)
              : null,
          )
        : null

      const linksRow = (card.billingUrl || card.secondaryBillingUrl)
        ? h('div', { className: 'ca-qcard-links' },
            card.billingUrl
              ? h('a', {
                  href: card.billingUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'ca-qcard-ext-link',
                }, `${card.billingLabel || '前往额度中心查询剩余量'} ↗`)
              : null,
            card.secondaryBillingUrl
              ? h('a', {
                  href: card.secondaryBillingUrl,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  className: 'ca-qcard-ext-link ca-qcard-ext-subtle',
                }, `${card.secondaryBillingLabel || '控制台'} ↗`)
              : null,
          )
        : null

      if (!hasWindows && !hasCredits) {
        return h('div', { className: 'ca-qcard-empty-wrap' },
          h('div', { className: 'ca-qcard-note' }, card.note || '无订阅窗口'),
          linksRow,
        )
      }
      return h('div', { className: 'ca-qcard-bars' },
        creditBlock,
        hasWindows ? card.windows.map((w) => {
          const tone = quotaTone(w.remainingPercent)
          const resetText = formatResetCountdown(w.resetsAt)
          return h('div', { key: w.id, className: 'ca-qbar-item' },
            h('div', { className: 'ca-qbar-meta' },
              h('span', { className: 'ca-qbar-label' }, w.label),
              h('span', { className: 'ca-qbar-right' },
                resetText ? h('span', { className: 'ca-qbar-reset' }, resetText) : null,
                h('span', { className: `ca-qbar-pct ca-qbar-pct-${tone}` }, `${w.remainingPercent}%`),
              ),
            ),
            h('div', { className: 'ca-qbar-track' },
              h('div', {
                className: `ca-qbar-fill ca-qbar-fill-${tone}`,
                style: { width: `${Math.max(0, Math.min(100, w.remainingPercent))}%` },
              }),
            ),
          )
        }) : null,
        linksRow,
      )
    }

    // ------------------------------------------------------------------------
    // Surface 1: Orca-Style Primary Agent Switcher (Hero + Active Header)
    // ------------------------------------------------------------------------

    function OrcaAgentSwitcher({
      sessionId,
      variant, // 'hero' | 'header'
      directory,
      loadModels,
      selectModel,
      useProjection,
      quotaStore,
      presetStore,
      balanceStore,
      ctx,
      useMediaQuery,
    }) {
      const isSheet = useNarrowSheet(useMediaQuery)
      const dirState = useAgentDirectory(directory, loadModels)
      const quotas = useStore(quotaStore)
      const presetState = useStore(presetStore)
      const balance = useStore(balanceStore)
      const chatSettingsForm = React.useMemo(
        () => (typeof ctx?.get === 'function' ? ctx.get('configForms')?.get?.('ui-agent-preset') : undefined),
        [ctx],
      )
      const chatSettingsSnap = React.useSyncExternalStore(
        React.useCallback(fn => (chatSettingsForm && typeof chatSettingsForm.subscribe === 'function' ? chatSettingsForm.subscribe(fn) : NOOP_SUBSCRIBE()), [chatSettingsForm]),
        React.useCallback(() => (chatSettingsForm && typeof chatSettingsForm.getSnapshot === 'function' ? chatSettingsForm.getSnapshot() : null), [chatSettingsForm]),
      )
      const modelProj = typeof useProjection === 'function' ? useProjection(MODEL_PROJECTION_KEY) : null
      const bindingProj = typeof useProjection === 'function' ? useProjection(BINDING_PROJECTION_KEY) : null
      const activePresetId = (typeof useProjection === 'function' ? useProjection(PRESET_PROJECTION_KEY) : null) || presetState.defaultId || 'ptc'
      const presetSelectable = typeof useProjection === 'function' ? useProjection(PRESET_SELECTABLE_PROJECTION_KEY) === true : false

      const [open, setOpen] = React.useState(false)
      const [switching, setSwitching] = React.useState(false)
      const [missingTarget, setMissingTarget] = React.useState(null)
      const [panelStyle, setPanelStyle] = React.useState({})
      const triggerRef = React.useRef(null)
      const panelRef = React.useRef(null)

      React.useEffect(() => {
        if (presetState.status === 'idle') void presetStore.load()
      }, [presetState.status, presetStore])

      const groups = Array.isArray(dirState.groups) ? dirState.groups : []
      const cliAgents = React.useMemo(() => {
        if (!open) return []
        const list = []
        for (const rt of CLI_RUNTIME_ORDER) {
          const g = groups.find(item => item.id === AGENTS[rt].providerId)
          if (g && g.models.length > 0) list.push({ runtime: rt, agent: AGENTS[rt], group: g })
        }
        return list
      }, [open, groups])

      const hasNativeModels = React.useMemo(
        () => open && groups.some(g => runtimeFromProvider(g.id) === null && g.models.length > 0),
        [open, groups],
      )

      const currentRuntime = selectedRuntime(dirState, modelProj, bindingProj)

      const isNative = !currentRuntime
      const currentAgent = currentRuntime ? AGENTS[currentRuntime] : AGENTS.native
      const currentPresetInfo = presetLabelFor(
        presetState.presets.find(p => p.id === activePresetId)
        || presetState.unavailable?.[activePresetId]
        || { id: activePresetId },
      )
      const selectedId = dirState.current?.model ?? modelProj?.next?.model ?? modelProj?.model ?? modelProj?.lastUsed?.model
      const bindingKey = dshRoute(selectedId) ? currentRuntime + '|' + selectedId : currentRuntime
      const extSessionId = currentRuntime ? bindingProj?.sessions?.[bindingKey] : null

      const updatePosition = React.useCallback(() => {
        const el = triggerRef.current
        if (!el) return
        setPanelStyle(computePopoverStyle(el.getBoundingClientRect(), AGENT_MENU_WIDTH, 'left', 'bottom', 460))
      }, [])

      React.useLayoutEffect(() => {
        if (!open) return
        updatePosition()
        window.addEventListener('resize', updatePosition)
        window.addEventListener('scroll', updatePosition, true)
        return () => {
          window.removeEventListener('resize', updatePosition)
          window.removeEventListener('scroll', updatePosition, true)
        }
      }, [open, updatePosition])

      React.useEffect(() => {
        if (!open) return
        const onPointerDown = (e) => {
          if (triggerRef.current?.contains(e.target)) return
          if (panelRef.current?.contains(e.target)) return
          setOpen(false)
        }
        const onKeyDown = (e) => {
          if (e.key === 'Escape') {
            setOpen(false)
            triggerRef.current?.focus()
          }
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      const pickCliAgent = async (runtime, forceNative = false) => {
        if (switching || typeof selectModel !== 'function') return
        const target = resolveTargetModelForAgent(groups, runtime, dirState.current, forceNative)
        if (!target) return
        if (target.unavailable) { setMissingTarget(runtime); return }
        setMissingTarget(null)
        setSwitching(true)
        try {
          const result = await selectModel(target)
          if (result?.ok === false) return
          saveLastModelForAgent(runtime, target)
          setOpen(false)
        } finally {
          setSwitching(false)
        }
      }

      const canSwitchPreset = variant === 'hero' || presetSelectable

      const pickNativePreset = async (presetId) => {
        if (switching) return
        setSwitching(true)
        try {
          if (canSwitchPreset && sessionId && presetId && presetId !== activePresetId) {
            await presetStore.selectPreset(sessionId, presetId)
          }
          if (currentRuntime && typeof selectModel === 'function') {
            const target = resolveTargetModelForAgent(groups, 'native')
            if (target) {
              saveLastModelForAgent('native', target)
              await selectModel(target)
            }
          }
          setOpen(false)
        } finally {
          setSwitching(false)
        }
      }

      const busy = switching || dirState.pending !== null
      const triggerLabel = isNative
        ? (variant === 'hero'
            ? (isSheet && (currentPresetInfo.name === '智能体模式' || currentPresetInfo.name === '标准模式') ? 'DSH 原生' : `DSH · ${currentPresetInfo.name}`)
            : 'DSH 原生')
        : currentAgent.name

      const triggerTooltip = extSessionId
        ? `${currentAgent.name} · 已绑定本地会话 ${String(extSessionId).slice(0, 12)}`
        : `当前 Agent：${triggerLabel}（点击切换）`

      // Mirror official `dsh-client-ui-agent-preset` visibleModes():
      // On 0.4.1-alpha.1+, `agentPresets/list` still returns built-in `chat` even when
      // `ui-agent-preset.chatEnabled` is unset/false. Only hide it when the `ui-agent-preset`
      // form is ready (0.4.1+) and neither `isDefault` nor `chatEnabled === true` holds.
      const hideBuiltInChat = chatSettingsSnap?.status === 'ready'
        && chatSettingsSnap?.value?.chatEnabled !== true
      const visiblePresets = !open ? [] : (presetState.presets.length > 0
        ? presetState.presets
        : [{ id: 'ptc' }, { id: 'chat' }]).filter((p) => {
        if (runtimeFromProvider(p.id)) return false
        if (hideBuiltInChat && p.id === 'chat' && p.name === undefined && p.isDefault !== true) return false
        return true
      })

      const menu = open ? renderResponsivePopover({
        open,
        isSheet,
        onClose: () => setOpen(false),
        panelRef,
        className: 'ca-agent-menu',
        desktopStyle: panelStyle,
        role: 'menu',
        ariaLabel: '切换 Agent',
        sheetTitle: '切换 Agent',
        children: [
          h('div', { className: 'ca-agent-menu-scroll' },
            h('div', { className: 'ca-menu-sec-label' }, '本地 CLI Agent'),
            missingTarget ? h('div', { className: 'ca-err-bar', role: 'alert' },
              h('span', null, 'DSH 模型不可用，尚未切换。'),
              h('button', { type: 'button', className: 'ca-link-btn', disabled: busy,
                onClick: () => void pickCliAgent(missingTarget, true) },
                '使用 ' + AGENTS[missingTarget].name + ' 原生模型')) : null,
            cliAgents.length === 0
              ? h('div', { className: 'ca-empty' }, dirState.status === 'loading' ? '正在探测本地 CLI…' : '未检测到已启用的 CLI Agent')
              : cliAgents.map(({ runtime, agent }) => {
                  const selected = currentRuntime === runtime
                  const target = resolveTargetModelForAgent(groups, runtime, dirState.current)
                  const sourceRoute = dshRoute(target?.model)
                  const qCard = quotas.byRuntime[runtime]
                  const qSum = sourceRoute || target?.unavailable ? null : compactQuotaSummary(qCard)
                  const minPct = worstRemaining(qCard)
                  return h('button', {
                    key: runtime,
                    type: 'button',
                    role: 'menuitemradio',
                    'aria-checked': selected,
                    disabled: busy,
                    className: `ca-agent-opt ${selected ? 'ca-agent-opt-sel' : ''}`,
                    onClick: () => void pickCliAgent(runtime),
                  },
                    h('span', { className: 'ca-agent-opt-ico' },
                      h(AgentIcon, { runtime, size: isSheet ? 18 : 15, colored: true }),
                    ),
                    h('span', { className: 'ca-agent-opt-copy' },
                      h('span', { className: 'ca-agent-opt-head' },
                        h('span', { className: 'ca-agent-opt-name' }, agent.name),
                        qSum ? h('span', { className: `ca-agent-opt-quota ca-qtag-${quotaTone(minPct)}` }, qSum) : null,
                      ),
                      h('span', { className: 'ca-agent-opt-desc' },
                        sourceRoute ? 'DSH · ' + sourceRoute.provider + ' / ' + sourceRoute.model
                          : target?.unavailable ? '上次的 DSH 模型不可用' : agent.subtitle),
                    ),
                    selected ? h('span', { className: 'ca-row-check' }, h(CheckIcon)) : null,
                  )
                }),

            hasNativeModels ? h(React.Fragment, null,
              h('div', { className: 'ca-menu-divider' }),
              h('div', { className: 'ca-menu-sec-label ca-menu-sec-row' },
                h('span', null, canSwitchPreset ? 'DSH 原生模式' : '切换回 DSH 原生'),
                balance.primaryText ? h('span', { className: 'ca-menu-sec-meta' }, `余额 ${balance.primaryText}`) : null,
              ),
              canSwitchPreset
                ? visiblePresets.map((preset) => {
                    const selected = isNative && activePresetId === preset.id
                    const info = presetLabelFor(preset)
                    return h('button', {
                      key: preset.id,
                      type: 'button',
                      role: 'menuitemradio',
                      'aria-checked': selected,
                      disabled: busy,
                      className: `ca-agent-opt ${selected ? 'ca-agent-opt-sel' : ''}`,
                      onClick: () => void pickNativePreset(preset.id),
                    },
                      h('span', { className: 'ca-agent-opt-ico' },
                        h(AgentIcon, { runtime: 'native', size: isSheet ? 18 : 15, colored: selected }),
                      ),
                      h('span', { className: 'ca-agent-opt-copy' },
                        h('span', { className: 'ca-agent-opt-name' }, info.name),
                        h('span', { className: 'ca-agent-opt-desc' }, info.desc),
                      ),
                      selected ? h('span', { className: 'ca-row-check' }, h(CheckIcon)) : null,
                    )
                  })
                : h('button', {
                    type: 'button',
                    role: 'menuitemradio',
                    'aria-checked': isNative,
                    disabled: busy,
                    className: `ca-agent-opt ${isNative ? 'ca-agent-opt-sel' : ''}`,
                    onClick: () => void pickNativePreset(activePresetId),
                  },
                    h('span', { className: 'ca-agent-opt-ico' },
                      h(AgentIcon, { runtime: 'native', size: isSheet ? 18 : 15, colored: isNative }),
                    ),
                    h('span', { className: 'ca-agent-opt-copy' },
                      h('span', { className: 'ca-agent-opt-name' }, `DSH 原生（${currentPresetInfo.name}）`),
                      h('span', { className: 'ca-agent-opt-desc' }, currentPresetInfo.desc),
                    ),
                    isNative ? h('span', { className: 'ca-row-check' }, h(CheckIcon)) : null,
                  ),
            ) : null,
          ),
        ],
      }) : null

      const cls = variant === 'hero'
        ? `ca-hero-agent-btn ${open ? 'ca-hero-agent-open' : ''}`
        : `ca-header-badge ${open ? 'ca-header-badge-open' : ''}`

      return h('span', { className: 'ca-agent-anchor', 'data-cli-agent-switcher': variant },
        h('button', {
          ref: triggerRef,
          type: 'button',
          className: cls,
          disabled: busy,
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          title: triggerTooltip,
          onClick: () => {
            const next = !open
            setOpen(next)
            if (next) {
              setMissingTarget(null)
              if (typeof loadModels === 'function') loadModels()
              if (quotas.status === 'idle') void quotaStore.load(false)
              if (presetState.status === 'idle') void presetStore.load()
              if (balance.status === 'idle') void balanceStore.load(false)
            }
          },
        },
          h(AgentIcon, { runtime: currentRuntime || 'native', size: variant === 'hero' ? 15 : 13, colored: true }),
          h('span', { className: 'ca-agent-btn-label' }, triggerLabel),
          h(ChevronIcon, { open }),
        ),
        menu,
      )
    }

    // ------------------------------------------------------------------------
    // Surface 2: Focused Model + Inline Effort Picker (`conversation.input.model`)
    // Strictly scoped to the currently active Agent (no duplicate Agent tabs!)
    // ------------------------------------------------------------------------

    function AgentScopedModelPicker({ sessionId, locked, available, directory, load, select, permissionStore, slots, sessions, ctx, useProjection, useMediaQuery, useMobile }) {
      const isSheet = useNarrowSheet(useMediaQuery)
      const isTouchMobile = useTouchMobile(useMobile)
      const state = React.useSyncExternalStore(
        React.useCallback(fn => directory.subscribe(fn), [directory]),
        React.useCallback(() => directory.getSnapshot(), [directory]),
      )
      const permState = permissionStore ? useStore(permissionStore) : null
      const agentTeam = typeof useProjection === 'function' ? useProjection(TEAM_PROJECTION_KEY) : undefined
      const modelSelection = typeof useProjection === 'function' ? useProjection(MODEL_PROJECTION_KEY) : undefined
      const teamEnabled = agentTeam?.enabled === true
      const isListedSubagent = React.useSyncExternalStore(
        React.useCallback(
          fn => (sessions?.list && typeof sessions.list.subscribe === 'function' ? sessions.list.subscribe(fn) : NOOP_SUBSCRIBE()),
          [sessions],
        ),
        React.useCallback(
          () => Boolean(sessionId && sessions?.list && typeof sessions.list.getSnapshot === 'function'
            && sessions.list.getSnapshot()?.byId?.[sessionId]?.origin === 'subagent'),
          [sessions, sessionId],
        ),
      )
      const teamIconEntries = React.useSyncExternalStore(
        React.useCallback(
          fn => (slots && typeof slots.subscribe === 'function' ? slots.subscribe(TEAM_ICON_SLOT_KEY, fn) : NOOP_SUBSCRIBE()),
          [slots],
        ),
        React.useCallback(
          () => (slots && typeof slots.entries === 'function' ? slots.entries(TEAM_ICON_SLOT_KEY) : EMPTY_SLOT_ENTRIES),
          [slots],
        ),
      )
      const teamIconEntry = slots && typeof slots.entriesOfSlot === 'function'
        ? slots.entriesOfSlot(TEAM_ICON_SLOT_KEY)[0]
        : teamIconEntries[0]
      const TeamIconComp = typeof teamIconEntry?.component === 'function' ? teamIconEntry.component : null
      const teamPaneEntries = React.useSyncExternalStore(
        React.useCallback(
          fn => (slots && typeof slots.subscribe === 'function' ? slots.subscribe(TEAM_PANE_SLOT_KEY, fn) : NOOP_SUBSCRIBE()),
          [slots],
        ),
        React.useCallback(
          () => (slots && typeof slots.entries === 'function' ? slots.entries(TEAM_PANE_SLOT_KEY) : EMPTY_SLOT_ENTRIES),
          [slots],
        ),
      )
      const teamPaneList = slots && typeof slots.entriesOfSlot === 'function'
        ? slots.entriesOfSlot(TEAM_PANE_SLOT_KEY)
        : teamPaneEntries
      const agentTeamPaneEntry = Array.isArray(teamPaneList)
        ? teamPaneList.find(e => e?.options?.key === 'agent-team')
        : undefined

      const [open, setOpen] = React.useState(false)
      const [query, setQuery] = React.useState('')
      const [highlightIdx, setHighlightIdx] = React.useState(0)
      const [sourceFilter, setSourceFilter] = React.useState(null)
      const [providerFilter, setProviderFilter] = React.useState('')
      const [panelStyle, setPanelStyle] = React.useState({})
      const [toastText, setToastText] = React.useState(null)
      const [teamPending, setTeamPending] = React.useState(false)

      const triggerRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const searchRef = React.useRef(null)
      const itemRefs = React.useRef([])

      React.useEffect(() => {
        if (available && state.status === 'idle') load()
      }, [available, state.status, load])

      // Session switches need the trigger label, not the entire menu. Keep
      // directory snapshots shared and defer expanding routes until open.
      const allGroups = Array.isArray(state.groups) ? state.groups : EMPTY_DIR_STATE.groups
      const currentRuntime = runtimeFromProvider(state.current?.provider)
      const activeAgentKey = currentRuntime ?? 'native'
      const currentAgent = AGENTS[activeAgentKey]

      // Scope strictly to the currently selected Agent's provider group(s)
      const scopedGroups = React.useMemo(() => {
        if (!open || !available) return []
        return allGroups.filter(g => (runtimeFromProvider(g.id) ?? 'native') === activeAgentKey)
          .map(g => ({ ...g, agentKey: activeAgentKey, agent: currentAgent }))
      }, [open, available, allGroups, activeAgentKey, currentAgent])

      const currentChoice = React.useMemo(() => {
        if (!state.current) return null
        for (const g of allGroups) {
          if (g.id !== state.current.provider) continue
          const m = g.models.find(item => item.id === state.current.model)
          if (m) return { group: g, model: m }
        }
        return null
      }, [allGroups, state.current?.provider, state.current?.model])

      const supportsGateway = MODEL_GATEWAY_AGENTS.has(currentRuntime)
      const activeRoute = React.useMemo(() => supportsGateway && dshRoute(state.current?.model), [supportsGateway, state.current?.model])
      const source = supportsGateway ? (sourceFilter ?? (activeRoute ? 'dsh' : 'cli')) : 'cli'
      const browsingCurrent = !supportsGateway || (source === 'dsh') === Boolean(activeRoute)
      const providerGroups = React.useMemo(() => {
        if (!supportsGateway) return scopedGroups
        const groups = new Map()
        for (const group of scopedGroups) {
          for (const model of group.models) {
            const route = dshRoute(model.id)
            if ((source === 'dsh') !== Boolean(route)) continue
            const key = route?.provider ?? group.id
            if (!groups.has(key)) {
              const provider = route && allGroups.find(g => g.id === key)
              groups.set(key, { ...group, key, name: provider?.name || key, models: [] })
            }
            groups.get(key).models.push(model)
          }
        }
        return Array.from(groups.values())
      }, [scopedGroups, allGroups, supportsGateway, source])
      const selectedProvider = providerGroups.some(g => g.key === providerFilter) ? providerFilter : ''
      const visibleGroups = React.useMemo(() => source === 'dsh' && selectedProvider
        ? providerGroups.filter(g => g.key === selectedProvider) : providerGroups,
      [source, selectedProvider, providerGroups])
      const reasoning = currentChoice?.model?.reasoning
      const effectiveEffort = state.current?.reasoningEffort ?? reasoning?.defaultEffort
      const effortOptions = React.useMemo(() => {
        if (!open || !reasoning || !Array.isArray(reasoning.efforts) || reasoning.efforts.length === 0) return []
        const list = []
        if (reasoning.defaultEffort === undefined) {
          list.push({ id: undefined, label: '默认' })
        }
        for (const e of reasoning.efforts) {
          list.push({ id: e.id, label: e.name || e.id })
        }
        return list
      }, [open, reasoning])

      const effortDisplay = React.useMemo(() => {
        if (!currentChoice) return null
        if (!reasoning) return activeRoute ? null : state.retainedEffort || null
        if (!effectiveEffort) return null
        return reasoning.efforts?.find(e => e.id === effectiveEffort)?.name ?? effectiveEffort
      }, [currentChoice, reasoning, effectiveEffort, state.retainedEffort, activeRoute])

      const filteredSections = React.useMemo(() => {
        const q = query.trim().toLowerCase()
        return visibleGroups
          .map(g => ({
            group: g,
            models: !q ? g.models : g.models.filter(m =>
              String(m.name || '').toLowerCase().includes(q)
              || String(m.id || '').toLowerCase().includes(q)
              || String(m.description || '').toLowerCase().includes(q)
              || String(g.name || '').toLowerCase().includes(q),
            ),
          }))
          .filter(s => s.models.length > 0)
      }, [visibleGroups, query])

      const flatItems = React.useMemo(() => {
        const out = []
        for (const sec of filteredSections) {
          for (const m of sec.models) out.push({ group: sec.group, model: m })
        }
        return out
      }, [filteredSections])

      const totalScopedModels = React.useMemo(
        () => visibleGroups.reduce((sum, g) => sum + g.models.length, 0),
        [visibleGroups],
      )

      const updatePosition = React.useCallback(() => {
        const el = triggerRef.current
        if (!el) return
        setPanelStyle(computePopoverStyle(el.getBoundingClientRect(), PICKER_WIDTH, 'right', 'top', 460))
      }, [])

      React.useLayoutEffect(() => {
        if (!open) return
        updatePosition()
        window.addEventListener('resize', updatePosition)
        window.addEventListener('scroll', updatePosition, true)
        return () => {
          window.removeEventListener('resize', updatePosition)
          window.removeEventListener('scroll', updatePosition, true)
        }
      }, [open, updatePosition])

      React.useEffect(() => {
        if (!open) return
        const onPointerDown = (e) => {
          if (triggerRef.current?.contains(e.target)) return
          if (panelRef.current?.contains(e.target)) return
          setOpen(false)
        }
        const onKeyDown = (e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            setOpen(false)
            triggerRef.current?.focus()
          }
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      React.useEffect(() => {
        if (open && totalScopedModels > 4 && !isTouchMobile && !isSheet) {
          requestAnimationFrame(() => searchRef.current?.focus())
        }
      }, [open, totalScopedModels, isTouchMobile, isSheet])

      React.useEffect(() => {
        if (!toastText) return
        const id = setTimeout(() => setToastText(null), 3500)
        return () => clearTimeout(id)
      }, [toastText])

      const busy = state.pending !== null

      const switchSource = (next, provider = '') => {
        setSourceFilter(next)
        setProviderFilter(provider)
        setHighlightIdx(0)
        setQuery('')
      }

      const openPicker = () => {
        switchSource(activeRoute ? 'dsh' : 'cli', activeRoute?.provider || '')
        setOpen(true)
        load()
      }

      const handleSelectModel = async (group, model) => {
        if (busy || locked) return
        const sameModel = state.current?.provider === group.id && state.current?.model === model.id
        const nextEffort = sameModel
          ? (state.current?.reasoningEffort ?? model.reasoning?.defaultEffort)
          : model.reasoning?.defaultEffort
        const payload = {
          provider: group.id,
          model: model.id,
          ...(nextEffort !== undefined ? { reasoningEffort: nextEffort } : {}),
        }
        const res = await select(payload)
        if (res && !res.ok) {
          setToastText(res.error?.message || '切换模型失败')
          return
        }
        saveLastModelForAgent(group.agentKey, payload)
        setOpen(false)
        triggerRef.current?.focus()
      }

      const handleSelectEffort = async (effortId) => {
        if (busy || locked || !state.current) return
        if (effectiveEffort === effortId) return
        const payload = {
          provider: state.current.provider,
          model: state.current.model,
          ...(effortId !== undefined ? { reasoningEffort: effortId } : {}),
        }
        const res = await select(payload)
        if (res && !res.ok) setToastText(res.error?.message || '切换思考深度失败')
        else saveLastModelForAgent(activeAgentKey, payload)
      }

      const onSearchKeyDown = (e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          if (flatItems.length > 0) {
            const next = (highlightIdx + 1) % flatItems.length
            setHighlightIdx(next)
            itemRefs.current[next]?.scrollIntoView({ block: 'nearest' })
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          if (flatItems.length > 0) {
            const next = (highlightIdx - 1 + flatItems.length) % flatItems.length
            setHighlightIdx(next)
            itemRefs.current[next]?.scrollIntoView({ block: 'nearest' })
          }
        } else if (e.key === 'Enter') {
          e.preventDefault()
          const item = flatItems[highlightIdx]
          if (item) void handleSelectModel(item.group, item.model)
        }
      }

      const waiting = !currentChoice && state.status === 'loading'
      const showTeam = teamEnabled && !waiting
      const hasTeamControl = Boolean(sessionId && !isListedSubagent && agentTeam !== undefined && agentTeam !== null)
      const triggerName = waiting
        ? '加载中…'
        : (currentChoice?.model?.name || activeRoute?.model || state.current?.model || '选择模型')

      const handleToggleTeam = async (nextEnabled) => {
        if (locked || teamPending || !sessionId || !hasTeamControl) return
        const paneFace = typeof agentTeamPaneEntry?.inject === 'function'
          ? agentTeamPaneEntry.inject(sessionId)
          : null
        if (!nextEnabled && modelSelection != null && modelSelection.lastUsed != null && typeof paneFace?.requestDisableConfirmation === 'function') {
          setOpen(false)
          paneFace.requestDisableConfirmation()
          return
        }
        setTeamPending(true)
        try {
          if (typeof paneFace?.selectTeamMode === 'function') {
            const warning = await paneFace.selectTeamMode(nextEnabled)
            if (warning) setToastText(String(warning))
            return
          }
          const remoteTeams = typeof ctx?.get === 'function'
            ? (ctx.get('remote:agentTeams') ?? ctx.get('remote.agentTeams'))
            : undefined
          let resp
          if (remoteTeams && typeof remoteTeams.setEnabled === 'function') {
            resp = await remoteTeams.setEnabled(sessionId, nextEnabled)
          } else if (ctx?.connection?.rpc) {
            resp = await ctx.connection.rpc.call('/api', 'agentTeams/setEnabled', {
              args: { sessionId, enabled: nextEnabled },
            })
          }
          if (resp && !resp.ok) {
            throw new Error(resp.error?.message || resp.error?.code || '切换失败')
          }
          try {
            const cfgForm = typeof ctx?.get === 'function' ? ctx.get('configForms')?.get?.('agent-team') : undefined
            const saved = await cfgForm?.set?.('defaultEnabled', nextEnabled)
            if (saved === false) {
              setToastText('本次会话已切换，无法确认新会话的默认值是否已保存')
            }
          } catch { /* ignore default save error */ }
        } catch (err) {
          setToastText(`无法确认智能体团队协作设置已保存，请重试：${err instanceof Error ? err.message : String(err)}`)
        } finally {
          setTeamPending(false)
        }
      }

      const saved = permState?.modelOptions?.[sessionId]?.[currentRuntime]
      const option = saved?.model === state.current?.model ? saved : undefined
      const fastAvailable = open && currentRuntime === 'codex' && /支持 Fast 加速/.test(currentChoice?.model.description || '')
      const isAgy = currentRuntime === 'agy'
      const nativeOrchestrator = isAgy && /orchestrat/i.test(state.current?.model || '')
      const executors = React.useMemo(() => isAgy
        ? scopedGroups.flatMap(g => g.models.filter(m => m.id !== 'default' && !/orchestrat/i.test(m.id)))
        : [], [isAgy, scopedGroups])
      const executor = React.useMemo(() => isAgy && option?.executor
        ? currentChoice?.group.models.find(m => m.id === option.executor) : undefined,
      [isAgy, currentChoice, option?.executor])
      const saveOption = async (value, effort = '') => {
        if (!sessionId || !state.current || busy || locked || permState?.saving) return
        const result = await permissionStore.setModelOption({
          sessionId, runtime: currentRuntime, model: state.current.model, value, effort,
        })
        if (result.error) setToastText(result.error)
      }
      const optionSelect = (label, value, choices, change, title) => h('div', { className: 'ca-effort-bar ca-advisor-bar' },
        h('span', { className: 'ca-effort-label', title }, label),
        h('select', {
          className: 'ca-advisor-select', value, 'aria-label': label, title,
          disabled: busy || locked || permState?.saving,
          onChange: e => { void change(e.target.value) },
        }, choices.map(o => h('option', { key: o.id, value: o.id }, o.name || o.id))),
      )
      const optionBadge = option?.speed === 'fast' ? 'Fast' : option?.speed === 'default' ? '标准'
        : option?.executor ? `→ ${executor?.name || option.executor}${option.effort ? ' · ' + option.effort : ''}` : ''

      // MiniMax Advisor (顾问模型) state & options when MiniMax Code is active
      const isMinimax = activeAgentKey === 'minimax'
      const effectiveAdvisor = isMinimax && permState
        ? ((sessionId && permState.minimaxAdvisor?.sessions?.[sessionId])
            || permState.minimaxAdvisor?.default
            || 'follow-local')
        : 'follow-local'
      const localAdv = permState?.localMinimaxAdvisor || { enabled: false, model: null }
      const shortModelName = (id) => {
        if (!id) return ''
        const parts = String(id).split('/')
        return parts[parts.length - 1]
      }
      const advisorOptions = React.useMemo(() => {
        if (!open || !isMinimax) return []
        const localLabel = localAdv.enabled && localAdv.model
          ? `跟随本地 (${shortModelName(localAdv.model)})`
          : '跟随本地 (未启用)'
        const opts = [
          { id: 'follow-local', label: localLabel },
          { id: 'off', label: '关闭' },
        ]
        const seenIds = new Set(['follow-local', 'off'])
        for (const g of scopedGroups) {
          for (const m of g.models) {
            if (!m.id || m.id === 'default' || seenIds.has(m.id)) continue
            seenIds.add(m.id)
            opts.push({ id: m.id, label: m.name || shortModelName(m.id) })
          }
        }
        return opts
      }, [open, isMinimax, scopedGroups, localAdv.enabled, localAdv.model])
      const advisorBadgeText = React.useMemo(() => {
        if (!isMinimax) return null
        if (effectiveAdvisor === 'off') return null
        if (effectiveAdvisor === 'follow-local') {
          return localAdv.enabled && localAdv.model ? `顾问 ${shortModelName(localAdv.model)}` : null
        }
        return `顾问 ${shortModelName(effectiveAdvisor)}`
      }, [isMinimax, effectiveAdvisor, localAdv.enabled, localAdv.model])

      if (!available) return null
      let rowCounter = 0

      const popover = open ? renderResponsivePopover({
        open,
        isSheet,
        onClose: () => setOpen(false),
        panelRef,
        className: 'ca-picker-panel',
        desktopStyle: panelStyle,
        role: 'dialog',
        ariaLabel: `${currentAgent.name} 模型选择`,
        children: [
          // Clean scoped header (no duplicate Agent tabs!)
          h('div', { className: 'ca-picker-head' },
            h(AgentIcon, { runtime: activeAgentKey, size: isSheet ? 16 : 14, colored: true }),
            h('span', { className: 'ca-picker-head-title' }, `${currentAgent.name} 模型`),
            h('span', { className: 'ca-picker-head-count' }, String(totalScopedModels)),
            isSheet ? h(SheetCloseBtn, { onClick: () => setOpen(false) }) : null,
          ),

          supportsGateway ? h('div', { className: 'ca-source', role: 'group', 'aria-label': '模型来源' },
            [['cli', 'CLI 原生'], ['dsh', 'DSH 模型']].map(([id, label]) =>
              h('button', {
                key: id, type: 'button', disabled: busy, 'aria-pressed': source === id,
                onClick: () => switchSource(id),
              }, label)),
          ) : null,
          source === 'dsh' && providerGroups.length ? h('label', { className: 'ca-provider-filter' },
            h('span', null, '供应商'),
            h('select', {
              'aria-label': 'DSH 供应商', className: 'ca-advisor-select',
              value: selectedProvider, disabled: busy,
              onChange: e => switchSource('dsh', e.target.value),
            }, h('option', { value: '' }, '全部供应商'),
            providerGroups.map(g => h('option', { key: g.key, value: g.key }, g.name + ' · ' + g.models.length))),
          ) : null,
          totalScopedModels > 4 ? h('div', { className: 'ca-search-wrap' },
            h(SearchIcon),
            h('input', {
              ref: searchRef,
              type: 'text',
              className: 'ca-search-input',
              placeholder: `搜索 ${currentAgent.name} 模型…`,
              value: query,
              onChange: (e) => { setQuery(e.target.value); setHighlightIdx(0) },
              onKeyDown: onSearchKeyDown,
            }),
            query ? h('button', {
              type: 'button',
              className: 'ca-search-clear',
              'aria-label': '清空搜索',
              onClick: () => { setQuery(''); setHighlightIdx(0); searchRef.current?.focus() },
            }, '×') : null,
          ) : null,

          state.status === 'loading' && scopedGroups.length === 0
            ? h('div', { className: 'ca-empty' }, '正在探测模型列表…')
            : null,
          state.error
            ? h('div', { className: 'ca-err-bar' },
                h('span', null, state.error),
                h('button', { type: 'button', className: 'ca-link-btn', onClick: load }, '重试'),
              )
            : null,
          toastText ? h('div', { className: 'ca-err-bar' }, toastText) : null,
          activeRoute && !waiting && !currentChoice
            ? h('div', { className: 'ca-err-bar', role: 'alert' }, '当前 DSH 模型不可用，请重新选择。') : null,

          h('div', { className: 'ca-model-list', role: 'listbox' },
            filteredSections.length === 0 && state.status !== 'loading'
              ? h('div', { className: 'ca-empty' }, source === 'dsh' && !providerGroups.length
                  ? '请先在 DSH 设置中添加供应商和模型，再重新打开此菜单。' : '未找到匹配的模型')
              : filteredSections.map(({ group, models }) =>
                h('div', { key: group.key || group.id, className: 'ca-group' },
                  visibleGroups.length > 1
                    ? h('div', { className: 'ca-group-head' },
                        h('span', { className: 'ca-group-name' }, group.name),
                        h('span', { className: 'ca-group-count' }, String(models.length)),
                      )
                    : null,
                  models.map((model) => {
                    const idx = rowCounter++
                    const selected = state.current?.provider === group.id && state.current?.model === model.id
                    const highlighted = idx === highlightIdx
                    const subline = model.description || (model.id !== model.name && model.id !== 'default' ? model.id : '')
                    const badge = parseModelBillingBadges(model.description)
                    const remoteId = source === 'dsh' && dshRoute(model.id)?.model
                    const cleanSubline = remoteId ? (remoteId === model.name ? null : remoteId)
                      : model.description ? badge.cleanSubline : subline
                    return h('button', {
                      key: `${group.id}/${model.id}`,
                      ref: (node) => { itemRefs.current[idx] = node },
                      type: 'button',
                      role: 'option',
                      'aria-selected': selected,
                      disabled: busy || locked,
                      className: `ca-model-row ${selected ? 'ca-model-row-selected' : ''} ${highlighted ? 'ca-model-row-hl' : ''}`,
                      onMouseEnter: () => setHighlightIdx(idx),
                      onClick: () => void handleSelectModel(group, model),
                    },
                      h('span', { className: 'ca-row-copy' },
                        h('span', { className: 'ca-row-title' }, model.name),
                        cleanSubline ? h('span', { className: 'ca-row-sub' }, cleanSubline) : null,
                      ),
                      badge.creditLabel
                        ? h('span', {
                            className: `ca-credit-chip ${badge.isFreeCredit ? 'ca-credit-free' : ''}`,
                          }, badge.creditLabel)
                        : null,
                      !badge.creditLabel && badge.noCreditLabel
                        ? h('span', { className: 'ca-credit-chip ca-credit-free' }, badge.noCreditLabel)
                        : null,
                      badge.highUsageLabel
                        ? h('span', { className: 'ca-credit-chip' }, badge.highUsageLabel)
                        : null,
                      selected ? h('span', { className: 'ca-row-check' }, h(CheckIcon)) : null,
                    )
                  }),
                ),
              ),
          ),

          sessionId && permissionStore && source === 'cli' && !activeRoute && currentRuntime === 'codex' && (fastAvailable || option?.speed)
            ? optionSelect('响应速度', option?.speed || '', [
                { id: '', name: '跟随 Codex' }, { id: 'default', name: '标准' },
                ...(fastAvailable ? [{ id: 'fast', name: 'Fast · 更高用量' }] : []),
              ], saveOption, '仅对当前会话的此模型生效，不修改本地 Codex 配置') : null,
          sessionId && permissionStore && isAgy && currentChoice && state.current.model !== 'default'
            ? optionSelect(nativeOrchestrator ? '原生执行者' : 'Hub 执行者', option?.executor || '', [
                { id: '', name: nativeOrchestrator ? '跟随 AgY Orchestrator' : '关闭 · 单模型' }, ...executors,
              ], id => {
                const target = executors.find(m => m.id === id)
                const effort = target?.reasoning?.defaultEffort || target?.reasoning?.efforts?.find(e => e.id === 'high')?.id
                return saveOption(id, effort)
              }, nativeOrchestrator ? '需要 AgY ACP 支持原生执行者选项' : 'Hub Orchestrator · 当前模型先规划，执行者在同一会话继续。只读模式不执行。') : null,
          executor?.reasoning?.efforts?.length
            ? optionSelect('执行深度', option.effort || '', [{ id: '', name: '默认' }, ...executor.reasoning.efforts],
                effort => saveOption(executor.id, effort)) : null,
          option?.executor && !nativeOrchestrator ? h('div', { className: 'ca-team-desc ca-executor-desc' },
            'Hub Orchestrator · 当前模型先规划，执行者接续处理。只读模式仅规划。') : null,

          isMinimax && permissionStore ? h('div', { className: 'ca-effort-bar ca-advisor-bar' },
            h('span', { className: 'ca-effort-label', title: 'MiniMax Code 顾问模型（架构/代码把关，主模型负责干活）' }, '顾问模型'),
            h('select', {
              className: 'ca-advisor-select',
              value: effectiveAdvisor,
              disabled: busy || locked || permState?.saving,
              onChange: (e) => {
                void permissionStore.setMinimaxAdvisor({
                  advisor: e.target.value,
                  scope: sessionId ? 'session' : 'default',
                  sessionId: sessionId || '',
                })
              },
            },
              advisorOptions.map(opt => h('option', { key: opt.id, value: opt.id }, opt.label)),
            ),
          ) : null,

          browsingCurrent && (!selectedProvider || selectedProvider === activeRoute?.provider) && effortOptions.length > 0 ? h('div', { className: 'ca-effort-bar' },
            h('span', { className: 'ca-effort-label' }, '思考深度'),
            h('div', { className: 'ca-effort-pills' },
              effortOptions.map((opt) => {
                const isSelected = effectiveEffort === opt.id
                return h('button', {
                  key: opt.id ?? '__default',
                  type: 'button',
                  disabled: busy || locked,
                  className: `ca-effort-pill ${isSelected ? 'ca-effort-pill-on' : ''}`,
                  onClick: () => void handleSelectEffort(opt.id),
                }, opt.label)
              }),
            ),
          ) : null,

          hasTeamControl ? h('div', { className: 'ca-effort-bar ca-team-bar', 'data-cli-team-bar': '' },
            h('div', { className: 'ca-team-head' },
              h('span', { className: 'ca-team-title-wrap' },
                TeamIconComp
                  ? h('span', { className: `ca-team-title-icon${teamEnabled ? ' ca-team-title-icon-on' : ''}`, 'aria-hidden': 'true' }, h(TeamIconComp, { size: 14 }))
                  : null,
                h('span', { className: 'ca-team-title' }, '智能体团队协作'),
              ),
              h('button', {
                type: 'button',
                role: 'switch',
                'aria-checked': teamEnabled,
                'aria-label': '开启智能体团队协作',
                disabled: locked || teamPending || modelSelection === undefined,
                className: `ca-switch ${teamEnabled ? 'ca-switch-on' : ''}`,
                onClick: () => { void handleToggleTeam(!teamEnabled) },
              }, h('span', { className: 'ca-switch-thumb' })),
            ),
            h('div', { className: 'ca-team-desc' }, '通过共享任务板协调多个智能体的分工与进度，复杂任务表现更佳，token 开销也相应更高。'),
          ) : null,
        ],
      }) : null

      return h('div', { className: 'ca-picker-root', 'data-cli-agent-picker': '' },
        h('button', {
          ref: triggerRef,
          type: 'button',
          disabled: locked,
          className: `ca-trigger ${open ? 'ca-trigger-open' : ''}${showTeam ? ' ca-trigger-team' : ''}`,
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          'aria-busy': busy,
          title: `${currentAgent.name} · ${activeRoute ? 'DSH / ' + activeRoute.provider + ' / ' : ''}${triggerName}${effortDisplay ? ` · ${effortDisplay}` : ''}${showTeam ? ' · Team' : ''}`,
          onClick: () => { if (open) setOpen(false); else openPicker() },
        },
          h('span', { className: 'ca-trigger-icon-wrap' },
            h(AgentIcon, { runtime: activeAgentKey, size: 15 }),
          ),
          h('span', { className: 'ca-trigger-model' }, triggerName),
          activeRoute ? h('span', { className: 'ca-trigger-advisor', title: 'DSH · ' + activeRoute.provider }, activeRoute.provider) : null,
          optionBadge ? h('span', { className: 'ca-trigger-advisor', title: optionBadge }, optionBadge) : null,
          advisorBadgeText ? h('span', { className: 'ca-trigger-advisor', title: `MiniMax ${advisorBadgeText}` }, advisorBadgeText) : null,
          showTeam && TeamIconComp
            ? h('span', { className: 'ca-trigger-team-icon', 'aria-hidden': 'true' }, h(TeamIconComp, { size: 14 }))
            : null,
          effortDisplay ? h('span', { className: 'ca-trigger-effort' }, effortDisplay) : null,
          busy ? h('span', { className: 'ca-busy-dot', 'aria-hidden': 'true' }) : h(ChevronIcon, { open }),
        ),
        popover,
      )
    }

    // ------------------------------------------------------------------------
    // Surface 3: Current-Agent-Only Quota / DSH Balance Pill
    // (`conversation.hero.options` & `conversation.composer.dock`)
    // ------------------------------------------------------------------------

    function ActiveAgentQuotaPill({ directory, loadModels, useProjection, quotaStore, balanceStore, runtimeStatusStore, align = 'left', prefer = 'top', useMediaQuery }) {
      const isSheet = useNarrowSheet(useMediaQuery)
      const quotas = useStore(quotaStore)
      const balance = useStore(balanceStore)
      const modelSel = useProjection(MODEL_PROJECTION_KEY)
      const binding = useProjection(BINDING_PROJECTION_KEY)

      const [open, setOpen] = React.useState(false)
      const [panelStyle, setPanelStyle] = React.useState({})
      const pillRef = React.useRef(null)
      const panelRef = React.useRef(null)

      React.useEffect(() => {
        if (quotas.status === 'idle') void quotaStore.load(false)
      }, [quotas.status, quotaStore])

      React.useEffect(() => {
        if (balance.status === 'idle') void balanceStore.load(false)
      }, [balance.status, balanceStore])

      const dirState = useAgentDirectory(directory, loadModels)
      const activeRuntime = selectedRuntime(dirState, modelSel, binding)

      const isNative = !activeRuntime
      const activeCard = activeRuntime ? quotas.byRuntime[activeRuntime] : null

      const updatePosition = React.useCallback(() => {
        const el = pillRef.current
        if (!el) return
        setPanelStyle(computePopoverStyle(el.getBoundingClientRect(), QUOTA_CARD_WIDTH, align, prefer, 420))
      }, [align, prefer])

      React.useLayoutEffect(() => {
        if (!open) return
        updatePosition()
        window.addEventListener('resize', updatePosition)
        window.addEventListener('scroll', updatePosition, true)
        return () => {
          window.removeEventListener('resize', updatePosition)
          window.removeEventListener('scroll', updatePosition, true)
        }
      }, [open, updatePosition])

      React.useEffect(() => {
        if (!open) return
        const onPointerDown = (e) => {
          if (pillRef.current?.contains(e.target)) return
          if (panelRef.current?.contains(e.target)) return
          setOpen(false)
        }
        const onKeyDown = (e) => {
          if (e.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      const available = useStore(runtimeStatusStore).updates?.items?.[activeRuntime]
      const selectedModel = dirState.current?.model ?? modelSel?.next?.model ?? modelSel?.model ?? modelSel?.lastUsed?.model
      const route = MODEL_GATEWAY_AGENTS.has(activeRuntime) && dshRoute(selectedModel)
      if (route) {
        const label = 'DSH · ' + route.provider
        return h('span', { className: 'ca-dock-anchor', 'data-cli-agents-quota': prefer === 'bottom' ? 'hero' : 'dock' },
          h('span', { className: 'ca-dock-pill ca-source-pill',
            title: AGENTS[activeRuntime].name + ' · ' + route.provider + ' / ' + route.model + ' · 由 DSH 供应商计费' },
            h('span', { className: 'ca-dock-pill-main' },
              h(AgentIcon, { runtime: activeRuntime, size: 13 }),
              h('span', { className: 'ca-dock-text' }, label))))
      }
      const reminder = available?.status === 'available'
        ? 'CLI 可更新至 v' + available.latest + ' · 插件 → dsh-agents-hub → 设置' : null
      const primaryWindow = activeCard?.windows?.[0] ?? null
      const summaryText = compactQuotaSummary(activeCard)
      const pillTone = primaryWindow ? quotaTone(primaryWindow.remainingPercent) : 'neutral'

      const isRefreshing = isNative ? balance.status === 'loading' : quotas.status === 'loading'
      const updatedAt = isNative ? balance.updatedAt : (activeCard?.updatedAt || quotas.updatedAt)

      const popover = open ? renderResponsivePopover({
        open,
        isSheet,
        onClose: () => setOpen(false),
        panelRef,
        className: 'ca-quota-panel',
        desktopStyle: panelStyle,
        role: 'dialog',
        ariaLabel: isNative ? 'DeepSeek 账号余额' : `${activeCard?.name || 'CLI'} 订阅额度`,
        children: [
          h('div', { className: 'ca-quota-head' },
            h('div', { className: 'ca-quota-head-left' },
              h(AgentIcon, { runtime: activeRuntime || 'native', size: 15 }),
              h('span', { className: 'ca-quota-title' },
                isNative ? 'DeepSeek 账号余额' : (activeCard?.name || AGENTS[activeRuntime]?.name || '订阅额度')),
              !isNative && activeCard?.plan && activeCard.plan !== activeCard.name
                ? h('span', { className: 'ca-qcard-plan' }, activeCard.plan)
                : null,
            ),
            h('div', { className: 'ca-quota-head-actions' },
              h('button', {
                type: 'button',
                className: 'ca-refresh-btn',
                disabled: isRefreshing,
                onClick: () => {
                  if (isNative) void balanceStore.load(true)
                  else void quotaStore.load(true)
                },
              },
                h(RefreshIcon, { spinning: isRefreshing }),
                h('span', null, '刷新'),
              ),
              isSheet ? h(SheetCloseBtn, { onClick: () => setOpen(false) }) : null,
            ),
          ),

          reminder ? h('div', { className: 'ca-cli-reminder', title: available.via }, reminder) : null,
          isNative
            ? h('div', { className: 'ca-dsh-bal-body' },
                balance.status === 'ready' && (balance.wallets.length > 0 || balance.bonusWallets.length > 0)
                  ? h(React.Fragment, null,
                      balance.wallets.map((w, i) =>
                        h('div', { key: `w-${i}`, className: 'ca-bal-row' },
                          h('span', { className: 'ca-bal-label' }, `充值余额（${w.currency || 'CNY'}）`),
                          h('span', { className: 'ca-bal-val' }, formatWalletAmount(w) || '—'),
                        ),
                      ),
                      balance.bonusWallets.map((w, i) =>
                        h('div', { key: `b-${i}`, className: 'ca-bal-row' },
                          h('span', { className: 'ca-bal-label' }, `赠送余额（${w.currency || 'CNY'}）`),
                          h('span', { className: 'ca-bal-val' }, formatWalletAmount(w) || '—'),
                        ),
                      ),
                    )
                  : h('div', { className: 'ca-qcard-note' },
                      balance.status === 'loading'
                        ? '正在查询 DeepSeek 余额…'
                        : '未登录 DeepSeek 账号或当前使用自部署模型'),
              )
            : h('div', { className: 'ca-single-quota-body' },
                h(QuotaCardBody, { card: activeCard }),
              ),

          h('div', { className: 'ca-quota-foot' },
            h('span', { className: 'ca-quota-foot-hint' }, '全部订阅档次、积分与统计可在「插件 → dsh-agents-hub → 设置」查看'),
            updatedAt ? h('span', { className: 'ca-quota-age' }, formatUpdatedAge(updatedAt)) : null,
          ),
        ],
      }) : null

      // Collapsed pill label for current agent only
      let pillLabel
      let pillBar = null
      if (isNative) {
        pillLabel = balance.primaryText
          ? `余额 ${balance.primaryText}`
          : (balance.status === 'loading' ? '查询余额…' : 'DSH 余额')
      } else if (summaryText) {
        pillLabel = summaryText
        pillBar = primaryWindow ? h('span', { className: 'ca-mini-bar' },
          h('span', {
            className: `ca-mini-fill ca-qbar-fill-${pillTone}`,
            style: { width: `${Math.max(4, primaryWindow.remainingPercent)}%` },
          }),
        ) : null
      } else {
        pillLabel = activeCard?.plan && activeCard.plan !== activeCard.name
          ? `${activeCard.name} · ${activeCard.plan}`
          : (activeCard?.name || AGENTS[activeRuntime]?.name || '订阅额度')
      }

      // Keep the primary percentage readable even when adjacent dock items grow.
      const percent = primaryWindow && !isNative ? primaryWindow.remainingPercent + '%' : ''
      const split = percent ? pillLabel.indexOf(percent) : -1
      const reading = split < 0 ? pillLabel : [
        h('span', { key: 'label', className: 'ca-quota-prefix' }, pillLabel.slice(0, split).trimEnd()),
        h('span', { key: 'value', className: 'ca-quota-value' }, percent),
        h('span', { key: 'rest', className: 'ca-quota-rest' }, pillLabel.slice(split + percent.length)),
      ]
      return h('span', { className: 'ca-dock-anchor', 'data-cli-agents-quota': prefer === 'bottom' ? 'hero' : 'dock' },
        h('button', {
          ref: pillRef,
          type: 'button',
          className: 'ca-dock-pill',
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          title: isNative ? '查看 DeepSeek 当前余额' : `查看 ${activeCard?.name || '当前 Agent'} 订阅额度 · ${pillLabel}`,
          'aria-label': reminder ? pillLabel + ' · ' + reminder : pillLabel,
          'data-cli-update': reminder ? 'available' : undefined,
          onClick: () => {
            const next = !open
            setOpen(next)
            if (next) {
              if (isNative) void balanceStore.load(false)
              else if (quotas.status === 'idle') void quotaStore.load(false)
            }
          },
        },
          h('span', { className: 'ca-dock-pill-main' },
            h(AgentIcon, { runtime: activeRuntime || 'native', size: 13 }),
            h('span', { className: 'ca-dock-text' }, reading),
          ),
          pillBar ? h('span', { className: 'ca-mini-space', 'aria-hidden': true }, pillBar) : null,
          isSheet && prefer === 'bottom'
            ? h('span', { className: 'ca-dock-hero-chev', 'aria-hidden': 'true' }, '›')
            : null,
        ),
        popover,
      )
    }

    // ------------------------------------------------------------------------
    // Surface 3b: Per-Session Cost & Token Card (`conversation.composer.dock`)
    // ------------------------------------------------------------------------

    function SessionCostPill({ useProjection, quotaStore, usageStore, useMediaQuery }) {
      const isSheet = useNarrowSheet(useMediaQuery)
      const data = useProjection(USAGE_PROJECTION_KEY)
      const contextPressure = useProjection('contextPressure')
      const [open, setOpen] = React.useState(false)
      const [panelStyle, setPanelStyle] = React.useState({})
      const pillRef = React.useRef(null)
      const panelRef = React.useRef(null)
      const lastSeenSigRef = React.useRef('')

      // Real-time refresh of live quota bar & Settings totals whenever a turn finishes
      const reqCount = data?.totals?.requests || 0
      const credCount = data?.totals?.creditsUsed || 0
      React.useEffect(() => {
        const sig = `${reqCount}:${credCount}`
        if (!lastSeenSigRef.current) {
          lastSeenSigRef.current = sig
          return
        }
        if (sig !== lastSeenSigRef.current) {
          lastSeenSigRef.current = sig
          if (quotaStore) void quotaStore.load(false)
          if (usageStore) void usageStore.load()
        }
      }, [reqCount, credCount, quotaStore, usageStore])

      const updatePosition = React.useCallback(() => {
        const el = pillRef.current
        if (!el) return
        setPanelStyle(computePopoverStyle(el.getBoundingClientRect(), 328, 'left', 'top', 440))
      }, [])

      React.useLayoutEffect(() => {
        if (!open) return
        updatePosition()
        window.addEventListener('resize', updatePosition)
        window.addEventListener('scroll', updatePosition, true)
        return () => {
          window.removeEventListener('resize', updatePosition)
          window.removeEventListener('scroll', updatePosition, true)
        }
      }, [open, updatePosition])

      React.useEffect(() => {
        if (!open) return
        const onPointerDown = (e) => {
          if (pillRef.current?.contains(e.target)) return
          if (panelRef.current?.contains(e.target)) return
          setOpen(false)
        }
        const onKeyDown = (e) => {
          if (e.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      if (!data || data.version !== 1 || !data.totals || (!(data.totals.totalTokens > 0) && !(data.totals.creditsUsed > 0))) {
        return null
      }

      const totals = data.totals
      const routes = Array.isArray(data.routes) ? data.routes : []
      const hasPriced = routes.some(r => r.priced)
      const hasCredits = (totals.creditsUsed || 0) > 0
      const hitPct = cacheHitPercent(totals)
      const costText = hasCredits
        ? `${formatCredits(totals.creditsUsed)}${hasPriced ? ` · ${formatUsd(totals.estimatedUsd)}` : ''}`
        : (hasPriced ? formatUsd(totals.estimatedUsd) : `${formatTokens(totals.totalTokens)} tok`)

      const ctxUsed = contextPressure?.projectedTokens ?? contextPressure?.pressureTokens
      const ctxWindow = contextPressure?.contextWindow
      const hasContext = typeof ctxUsed === 'number' && typeof ctxWindow === 'number' && ctxWindow > 0
      const ctxPct = hasContext ? Math.min(100, Math.round((ctxUsed / ctxWindow) * 100)) : null

      const popover = open ? renderResponsivePopover({
        open,
        isSheet,
        onClose: () => setOpen(false),
        panelRef,
        className: 'ca-quota-panel',
        desktopStyle: panelStyle,
        role: 'dialog',
        ariaLabel: '本次会话费用、积分与 Token 明细',
        children: [
          h('div', { className: 'ca-quota-head' },
            h('div', { className: 'ca-quota-head-left' },
              h(CoinIcon, { size: 15 }),
              h('span', { className: 'ca-quota-title' }, '本次会话消耗'),
            ),
            h('div', { className: 'ca-quota-head-actions' },
              h('span', { className: 'ca-cost-hero' },
                hasCredits ? formatCredits(totals.creditsUsed) : (hasPriced ? formatUsd(totals.estimatedUsd) : '未定价')),
              isSheet ? h(SheetCloseBtn, { onClick: () => setOpen(false) }) : null,
            ),
          ),

          h('div', { className: 'ca-cost-rows' },
            hasContext ? h('div', { className: 'ca-bal-row' },
              h('span', { className: 'ca-bal-label' }, '当前上下文'),
              h('span', { className: 'ca-bal-val' }, `~${formatTokens(ctxUsed)} / ${formatTokens(ctxWindow)}（${ctxPct}%）`),
            ) : null,
            hasCredits ? h('div', { className: 'ca-bal-row' },
              h('span', { className: 'ca-bal-label' }, '实扣积分'),
              h('span', { className: 'ca-bal-val' }, formatCredits(totals.creditsUsed)),
            ) : null,
            hasPriced && hasCredits ? h('div', { className: 'ca-bal-row' },
              h('span', { className: 'ca-bal-label' }, 'API 等效费用'),
              h('span', { className: 'ca-bal-val' }, formatUsd(totals.estimatedUsd)),
            ) : null,
            h('div', { className: 'ca-bal-row' },
              h('span', { className: 'ca-bal-label' }, '总 Token'),
              h('span', { className: 'ca-bal-val' }, `${formatTokens(totals.totalTokens)} tok`),
            ),
            h('div', { className: 'ca-bal-row' },
              h('span', { className: 'ca-bal-label' }, '未缓存输入'),
              h('span', { className: 'ca-bal-val' }, `${formatTokens(totals.inputTokens)}`),
            ),
            totals.cacheReadTokens > 0 ? h('div', { className: 'ca-bal-row' },
              h('span', { className: 'ca-bal-label' }, '缓存命中'),
              h('span', { className: 'ca-bal-val' },
                hitPct !== null ? `${formatTokens(totals.cacheReadTokens)}（${hitPct}%）` : formatTokens(totals.cacheReadTokens)),
            ) : null,
            totals.cacheWriteTokens > 0 ? h('div', { className: 'ca-bal-row' },
              h('span', { className: 'ca-bal-label' }, '缓存写入'),
              h('span', { className: 'ca-bal-val' }, formatTokens(totals.cacheWriteTokens)),
            ) : null,
            h('div', { className: 'ca-bal-row' },
              h('span', { className: 'ca-bal-label' }, '输出'),
              h('span', { className: 'ca-bal-val' }, formatTokens(totals.outputTokens)),
            ),
          ),

          routes.length > 0 ? h('div', { className: 'ca-cost-routes' },
            h('div', { className: 'ca-cost-sec-title' }, '分模型明细'),
            routes.map((r) => {
              const promptTok = (r.inputTokens || 0) + (r.cacheReadTokens || 0) + (r.cacheWriteTokens || 0)
              return h('div', { key: r.key, className: 'ca-cost-route' },
                h('div', { className: 'ca-cost-route-head' },
                  h('span', { className: 'ca-cost-route-name' },
                    h(AgentIcon, { runtime: r.agent || 'native', size: 13 }),
                    h('span', { className: 'ca-cost-route-model' }, dshRoute(r.model)?.model || r.model),
                  ),
                  h('span', { className: 'ca-cost-route-usd' },
                    (r.creditsUsed || 0) > 0
                      ? `${formatCredits(r.creditsUsed)}${r.priced ? ` · ${formatUsd(r.estimatedUsd)}` : ''}`
                      : (r.priced ? formatUsd(r.estimatedUsd) : '未定价')),
                ),
                h('div', { className: 'ca-cost-route-meta' },
                  h('span', null, [AGENTS[r.agent]?.name || r.provider, dshRoute(r.model)?.provider,
                    (r.requests || 1) + ' 次'].filter(Boolean).join(' · ')),
                  h('span', null, `${formatTokens(promptTok)} → ${formatTokens(r.outputTokens)}`),
                ),
              )
            }),
          ) : null,

          h('div', { className: 'ca-quota-foot' },
            h('span', { className: 'ca-quota-foot-hint' }, '按公开 API 参考价折算（订阅套餐内不额外扣费）'),
          ),
        ],
      }) : null

      return h('span', { className: 'ca-dock-anchor', 'data-cli-agents-cost': '' },
        h('button', {
          ref: pillRef,
          type: 'button',
          className: 'ca-dock-pill',
          'aria-haspopup': 'dialog',
          'aria-expanded': open,
          title: `本次会话 API 等效消耗：${costText}`,
          onClick: () => setOpen(v => !v),
        },
          h(CoinIcon, { size: 13 }),
          h('span', { className: 'ca-dock-text' },
            hasCredits
              ? `${formatCredits(totals.creditsUsed)} · ${formatTokens(totals.totalTokens)}`
              : (hasPriced ? `${formatUsd(totals.estimatedUsd)} · ${formatTokens(totals.totalTokens)}` : costText)),
        ),
        popover,
      )
    }

    // ------------------------------------------------------------------------
    // Surface 4: Settings Page — Full Subscriptions, Token Usage & USD Cost
    // ------------------------------------------------------------------------

    function QuotasSettingsPage({ quotaStore, balanceStore, usageStore, mcpToolsStore, permissionStore, runtimeStatusStore, aiBrowserStore }) {
      const quotas = useStore(quotaStore)
      const balance = useStore(balanceStore)
      const usage = useStore(usageStore)
      const mcpTools = useStore(mcpToolsStore)
      const permState = useStore(permissionStore)
      const runtimeStatus = useStore(runtimeStatusStore)
      const browserState = aiBrowserStore ? useStore(aiBrowserStore) : null
      const [confirmReset, setConfirmReset] = React.useState(false)
      const [catalog, setCatalog] = React.useState({})
      const [pending, setPending] = React.useState(null)
      const [installKeys, setInstallKeys] = React.useState({})
      const [working, setWorking] = React.useState(false)
      const [packageError, setPackageError] = React.useState('')
      const job = catalog.job
      const busy = working || job?.running
      const verbs = { install: '安装', uninstall: '卸载', update: '更新' }
      const sourceLabel = pkg => {
        if (pkg.source === 'brew') return 'Homebrew ' + (pkg.kind === 'cask' ? 'Cask' : 'Formula') + ' · ' + pkg.name
        if (pkg.source === 'npm') return 'npm 全局 · ' + pkg.name
        return pkg.name
      }

      React.useEffect(() => {
        let disposed = false
        let timer
        const scan = async () => {
          try {
            const next = await runtimeStatusStore.packages()
            if (disposed) return
            setCatalog(next)
            if (next.job?.running) timer = setTimeout(scan, 1400)
            else if (job?.running) {
              void runtimeStatusStore.load()
              void runtimeStatusStore.checkUpdates(true)
              void quotaStore.load(true)
            }
          } catch (err) {
            if (disposed) return
            setPackageError(err.message)
            if (job?.running) timer = setTimeout(scan, 3000)
          }
        }
        void scan()
        return () => { disposed = true; clearTimeout(timer) }
      }, [runtimeStatus.updatedAt, job?.key, job?.running])

      const updateItems = runtimeStatus.updates?.items ?? {}
      const checks = Object.entries(updateItems).filter(([id, check]) => catalog.packages?.[id]?.key === check.key)
      const newer = checks.filter(([, check]) => check.status === 'available').length
      const failures = checks.filter(([, check]) => check.status === 'unavailable').length
      const checked = checks.filter(([, check]) => check.status === 'current').length
      const confirmAction = async () => {
        if (!pending || busy) return
        setWorking(true)
        setPackageError('')
        setPending(null)
        try {
          const started = await runtimeStatusStore.packages(pending)
          setCatalog(prev => ({ ...prev, job: started }))
        } catch (err) {
          setPackageError(err.message)
          void runtimeStatusStore.load()
        } finally { setWorking(false) }
      }

      const [editingCmdId, setEditingCmdId] = React.useState(null)
      const [cmdDraft, setCmdDraft] = React.useState('')
      const [editingBrowserPath, setEditingBrowserPath] = React.useState(false)
      const [browserPathDraft, setBrowserPathDraft] = React.useState('')
      const [proxyServerDraft, setProxyServerDraft] = React.useState('')
      const [confirmClearProfile, setConfirmClearProfile] = React.useState(false)
      const [customIdleMode, setCustomIdleMode] = React.useState(false)
      const [idleCustomMinutes, setIdleCustomMinutes] = React.useState('')
      const [downloadDirDraft, setDownloadDirDraft] = React.useState('')
      const [allowedRootsDraft, setAllowedRootsDraft] = React.useState('')
      const [clearSiteDraft, setClearSiteDraft] = React.useState('')
      const [confirmClearSite, setConfirmClearSite] = React.useState(false)

      React.useEffect(() => {
        if (typeof browserState?.config?.proxyServer === 'string') {
          setProxyServerDraft(prev => prev || browserState.config.proxyServer)
        }
      }, [browserState?.config?.proxyServer])

      React.useEffect(() => {
        if (!browserState?.config) return
        const value = Number(browserState.config.idleTimeoutMinutes ?? 15)
        if (![5, 15, 30, 60, 240, 720, 1440, 0].includes(value)) {
          setCustomIdleMode(true)
          setIdleCustomMinutes(String(value))
        }
        if (typeof browserState.config.downloadDir === 'string') {
          setDownloadDirDraft(browserState.config.downloadDir)
        }
        if (Array.isArray(browserState.config.allowedFileRoots)) {
          setAllowedRootsDraft(browserState.config.allowedFileRoots.join('\n'))
        }
      }, [browserState?.config?.idleTimeoutMinutes, browserState?.config?.downloadDir, browserState?.config?.allowedFileRoots?.join('\n')])

      React.useEffect(() => {
        void runtimeStatusStore.load()
        void runtimeStatusStore.checkUpdates()
        void quotaStore.load(false)
        void balanceStore.load(false)
        void usageStore.load()
        void mcpToolsStore.load()
        void permissionStore.load()
        if (aiBrowserStore) void aiBrowserStore.loadStatus()
      }, [runtimeStatusStore, quotaStore, balanceStore, usageStore, mcpToolsStore, permissionStore, aiBrowserStore])

      const browserIdlePresets = [5, 15, 30, 60, 240, 720, 1440, 0]
      const browserIdleValue = Number(browserState?.config?.idleTimeoutMinutes ?? 15)
      const browserUptimeLabel = (() => {
        const ms = Number(browserState?.uptimeMs || 0)
        if (!browserState?.running || ms <= 0) return '—'
        const totalMin = Math.floor(ms / 60000)
        const hours = Math.floor(totalMin / 60)
        const minutes = totalMin % 60
        return hours > 0 ? `${hours} 小时 ${minutes} 分` : `${Math.max(1, minutes)} 分钟`
      })()
      const browserIdlePolicyLabel = browserIdleValue === 0
        ? '永不回收（常驻）'
        : (browserIdleValue >= 60 ? `${Math.round(browserIdleValue / 60 * 10) / 10} 小时` : `${browserIdleValue} 分钟`)

      const enabledRuntimeIds = React.useMemo(() => {
        if (runtimeStatus.runtimes.length > 0) {
          return runtimeStatus.runtimes.filter(r => r.enabled).map(r => r.id)
        }
        return CLI_RUNTIME_ORDER
      }, [runtimeStatus.runtimes])

      const orderedCards = React.useMemo(() => {
        return [...quotas.runtimes]
          .filter(c => enabledRuntimeIds.includes(c.runtime))
          .sort((a, b) => {
            const ha = (a.windows?.length || 0) > 0 ? 0 : 1
            const hb = (b.windows?.length || 0) > 0 ? 0 : 1
            return ha - hb
          })
      }, [quotas.runtimes, enabledRuntimeIds])

      const refreshing = quotas.status === 'loading' || balance.status === 'loading' || usage.status === 'loading' || runtimeStatus.savingId === '__all__'
      const totalHitPct = cacheHitPercent(usage.totals)
      const enabledCount = runtimeStatus.runtimes.filter(r => r.enabled && r.installed).length
      const installedCount = runtimeStatus.runtimes.filter(r => r.installed).length

      const handleToggleRuntime = async (item) => {
        const nextEnabled = !item.enabled
        await runtimeStatusStore.setRuntimeConfig({ runtime: item.id, enabled: nextEnabled })
        void quotaStore.load(true)
      }

      const handleSaveCustomCommand = async (item) => {
        const trimmed = cmdDraft.trim()
        await runtimeStatusStore.setRuntimeConfig({
          runtime: item.id,
          command: trimmed || null,
          ...(trimmed && !item.enabled ? { enabled: true } : {}),
        })
        setEditingCmdId(null)
        setCmdDraft('')
        void quotaStore.load(true)
      }

      return h('div', { className: 'ca-set-page' },
        h('div', { className: 'ca-set-head' },
          h('div', { className: 'ca-set-head-copy' },
            h('div', { className: 'ca-set-title' }, 'Agent 管理'),
            h('div', { className: 'ca-set-sub' },
              quotas.updatedAt
                ? `按需启用本地 CLI Agent、配置路径与权限，并实时聚合额度与消耗 · ${formatUpdatedAge(quotas.updatedAt)}`
                : '按需启用本地 CLI Agent、配置路径与权限，并实时聚合额度与消耗'),
          ),
          h('div', { className: 'ca-set-head-actions' },
            h('button', {
              type: 'button',
              className: 'ca-set-refresh',
              disabled: refreshing || busy,
              onClick: async () => {
                setPending(null)
                setPackageError('')
                await runtimeStatusStore.rescan()
                void runtimeStatusStore.checkUpdates(true)
                void quotaStore.load(true)
                void balanceStore.load(true)
                void usageStore.load()
                void mcpToolsStore.load()
                void permissionStore.load()
              },
            },
              h(RefreshIcon, { spinning: refreshing }),
              h('span', null, '扫描并刷新'),
            ),
          ),
        ),

        // 0. Per-Agent On-Demand Integration & Custom CLI Path Management Card
        h('div', { className: 'ca-set-card' },
          h('div', { className: 'ca-set-card-head' },
            h('div', { className: 'ca-set-card-id' },
              h(GaugeNavIcon, { size: 16 }),
              h('span', { className: 'ca-set-card-name' }, 'CLI 安装与管理'),
            ),
            h('div', { className: 'ca-qcard-badges' },
              h('span', { className: 'ca-qcard-plan' }, `已接入 ${enabledCount} / 已检测到 ${installedCount} / 共 ${CLI_RUNTIME_ORDER.length}`),
            ),
          ),
          h('div', { className: 'ca-qcard-note' },
            '安装、更新和卸载在运行 DSH 的主机上执行。右侧开关只控制接入。请先结束目标 CLI 的运行任务，再更新或卸载。'),
          h('div', { className: 'ca-cli-check' },
            h('span', { role: 'status' }, runtimeStatus.checkError || (runtimeStatus.checking
              ? '正在检查 CLI 版本…'
              : [newer ? newer + ' 个可更新' : '', checked ? checked + ' 个无需更新' : '',
                failures ? failures + ' 个检查失败' : ''].filter(Boolean).join(' · ') || '仅检查可识别的安装来源')),
            h('button', { type: 'button', className: 'ca-rt-path-btn', disabled: busy || runtimeStatus.checking,
              onClick: () => void runtimeStatusStore.checkUpdates(true) }, '检查更新'),
          ),
          packageError ? h('div', { className: 'ca-err-bar', role: 'alert' }, packageError) : null,
          runtimeStatus.error ? h('div', { className: 'ca-err-bar' }, runtimeStatus.error) : null,
          h('div', { className: 'ca-rt-list' },
            (runtimeStatus.runtimes.length > 0
              ? runtimeStatus.runtimes
              : CLI_RUNTIME_ORDER.map(id => ({
                  id,
                  name: AGENTS[id]?.name || id,
                  description: AGENTS[id]?.subtitle || '',
                  defaultCommand: id,
                  customCommand: '',
                  resolvedPath: '',
                  enabled: false,
                  installed: false,
                }))
            ).map((item) => {
              const info = AGENTS[item.id] || { name: item.name, subtitle: item.description }
              const primary = catalog.packages?.[item.id]
              const choices = primary ? [primary, ...(primary.alternatives || [])] : []
              const pkg = choices.find(option => option.key === installKeys[item.id]) || primary
              const check = pkg && updateItems[item.id]?.key === pkg.key ? updateItems[item.id] : null
              const confirm = pending?.runtime === item.id && pending?.key === pkg?.key && !busy
              const operation = job?.id === item.id ? job : null
              const isSaving = busy || runtimeStatus.savingId === item.id || runtimeStatus.savingId === '__all__'
              const isEditing = editingCmdId === item.id
              const statusLabel = item.installed
                ? (item.enabled ? '已接入' : '已安装 · 已停用')
                : (item.enabled ? '已启用 · 未检测到命令' : '未安装')
              const statusTone = item.installed
                ? (item.enabled ? 'ok' : 'muted')
                : (item.enabled ? 'warn' : 'muted')
              return h('div', { key: item.id, className: `ca-rt-row ${!item.enabled ? 'ca-rt-row-off' : ''}` },
                h('div', { className: 'ca-rt-top' },
                  h('div', { className: 'ca-rt-id' },
                    h('span', { className: 'ca-rt-ico-well' },
                      h(AgentIcon, { runtime: item.id, size: 16 }),
                    ),
                    h('div', { className: 'ca-rt-title-line' },
                      h('span', { className: 'ca-rt-name' }, info.name),
                      h('span', { className: `ca-rt-badge ca-rt-badge-${statusTone}` }, statusLabel),
                    ),
                  ),
                  h('button', {
                    type: 'button',
                    role: 'switch',
                    'aria-checked': Boolean(item.enabled),
                    'aria-label': `${item.enabled ? '停用' : '接入'} ${info.name}`,
                    disabled: isSaving,
                    className: `ca-switch ${item.enabled ? 'ca-switch-on' : ''}`,
                    onClick: () => void handleToggleRuntime(item),
                  }, h('span', { className: 'ca-switch-thumb' })),
                ),
                h('div', { className: 'ca-rt-subrow' },
                  h('span', { className: 'ca-rt-path', title: item.resolvedPath || item.customCommand || item.defaultCommand },
                    item.resolvedPath
                      ? item.resolvedPath
                      : (item.customCommand
                          ? `自定义路径：${item.customCommand}（未找到）`
                          : `默认命令：${item.defaultCommand}（点击“配置路径”可指定可执行文件）`)),
                  h('button', {
                    type: 'button',
                    className: 'ca-rt-path-btn',
                    disabled: isSaving,
                    onClick: () => {
                      if (isEditing) {
                        setEditingCmdId(null)
                        setCmdDraft('')
                      } else {
                        setEditingCmdId(item.id)
                        setCmdDraft(item.customCommand || '')
                      }
                    },
                  }, isEditing ? '收起' : (item.customCommand ? '修改路径' : '配置路径')),
                ),
                pkg ? h('div', { className: 'ca-cli-pkg' },
                  h('div', { className: 'ca-cli-source', title: pkg.path },
                    choices.length > 1 ? h('select', {
                      className: 'ca-advisor-select', value: pkg.key, disabled: isSaving,
                      'aria-label': info.name + ' 安装来源',
                      onChange: e => {
                        const key = e.target.value
                        setPending(null)
                        setInstallKeys(prev => ({ ...prev, [item.id]: key }))
                      },
                    }, choices.map(option => h('option', { key: option.key, value: option.key }, sourceLabel(option))))
                      : h('span', null, sourceLabel(pkg)),
                    pkg.version ? h('span', { className: 'ca-cli-ver', title: pkg.version },
                      'v' + String(pkg.version).replace(/^v/, '').split(',')[0]) : null,
                    check?.status === 'available' ? h('span', { className: 'ca-rt-badge ca-cli-new', title: check.via },
                      '可更新至 v' + check.latest) : null,
                    check?.status === 'unavailable' ? h('span', { className: 'ca-cli-note' }, '版本检查失败') : null,
                    check?.status === 'unsupported' ? h('span', { className: 'ca-cli-note' }, '请从原渠道检查版本') : null,
                    pkg.community ? h('span', { className: 'ca-rt-badge ca-rt-badge-warn' }, '第三方') : null,
                    pkg.external ? h('span', { className: 'ca-rt-badge ca-rt-badge-muted' }, '当前使用其他来源') : null),
                  h('div', { className: 'ca-rt-actions' },
                    operation?.running ? h('span', { role: 'status', className: 'ca-cli-running' },
                      h(RefreshIcon, { spinning: true }), '正在' + verbs[operation.action] + '…') :
                    pkg.actions.map(action => h('button', {
                      type: 'button', key: action, disabled: isSaving,
                      className: 'ca-rt-path-btn ca-cli-' + action,
                      title: pkg.commands?.[action] || (action === 'update' ? pkg.updateLabel : pkg.path),
                      'aria-label': verbs[action] + ' ' + info.name,
                      onClick: () => setPending({ runtime: item.id, action, key: pkg.key }),
                    }, verbs[action]))),
                  pkg.note ? h('div', { className: 'ca-cli-note' }, pkg.note) : null,
                  operation && !operation.running && !confirm ? h('div', {
                    role: 'status', className: 'ca-cli-note ' + (operation.error ? 'ca-cli-failed' : 'ca-cli-ok'),
                  }, operation.error || (operation.action === 'update' ? '更新命令已完成' : '已' + verbs[operation.action]) +
                    (operation.action === 'uninstall' && item.installed ? '，仍检测到其他来源的 CLI' : '')) : null,
                  confirm ? h('div', { className: 'ca-cli-confirm', role: 'group' },
                    h('strong', null, '确认' + verbs[pending.action] + ' ' + info.name + '？'),
                    h('code', null, pkg.commands?.[pending.action] || (pending.action === 'update' ? pkg.updateLabel : pkg.source === 'npm'
                      ? 'npm ' + pending.action + ' -g ' + pkg.name + (pending.action === 'install' ? '@latest' : '') : pkg.name)),
                    h('span', null, pkg.path),
                    pkg.community ? h('span', { className: 'ca-cli-failed' }, '这是社区维护的 zcode-app-cli，来自第三方。') : null,
                    pkg.external ? h('span', null, '当前生效路径与管理目标不同。操作只针对上方目标，扫描后默认命令可能切换。') : null,
                    h('span', null, pending.action === 'uninstall' ? '移除 CLI，保留账号、配置和会话。' :
                      '操作可能下载并执行安装程序，影响这台主机上的其他会话。'),
                    h('div', { className: 'ca-rt-actions' },
                      h('button', { type: 'button', className: 'ca-rt-path-btn', onClick: () => setPending(null) }, '取消'),
                      h('button', { type: 'button', className: 'ca-rt-save-btn', disabled: isSaving, onClick: confirmAction }, '确认' + verbs[pending.action])))
                    : null,
                ) : null,
                isEditing ? h('div', { className: 'ca-rt-editor' },
                  h('input', {
                    type: 'text',
                    className: 'ca-rt-input',
                    value: cmdDraft,
                    placeholder: `留空使用自动检测（默认 ${item.defaultCommand}），或粘贴完整可执行文件路径`,
                    onChange: (e) => setCmdDraft(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === 'Enter') void handleSaveCustomCommand(item)
                      if (e.key === 'Escape') { setEditingCmdId(null); setCmdDraft('') }
                    },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'ca-rt-save-btn',
                    disabled: isSaving,
                    onClick: () => void handleSaveCustomCommand(item),
                  }, '保存并检测'),
                  item.customCommand ? h('button', {
                    type: 'button',
                    className: 'ca-rt-path-btn',
                    disabled: isSaving,
                    onClick: async () => {
                      await runtimeStatusStore.setRuntimeConfig({ runtime: item.id, command: null })
                      setEditingCmdId(null)
                      setCmdDraft('')
                      void quotaStore.load(true)
                    },
                  }, '恢复默认') : null,
                ) : null,
              )
            }),
          ),
        ),

        // 1. Grand Total Usage & API-Equivalent USD Cost Summary Card
        h('div', { className: 'ca-set-card' },
          h('div', { className: 'ca-set-card-head' },
            h('div', { className: 'ca-set-card-id' },
              h(CoinIcon, { size: 16 }),
              h('span', { className: 'ca-set-card-name' }, '累计消耗统计（API 参考价折算）'),
            ),
            usage.totals.totalTokens > 0
              ? (confirmReset
                  ? h('div', { className: 'ca-qcard-badges' },
                      h('button', {
                        type: 'button',
                        className: 'ca-set-danger-btn',
                        onClick: () => { setConfirmReset(false); void usageStore.reset() },
                      }, '确认清空'),
                      h('button', {
                        type: 'button',
                        className: 'ca-refresh-btn',
                        onClick: () => setConfirmReset(false),
                      }, '取消'),
                    )
                  : h('button', {
                      type: 'button',
                      className: 'ca-refresh-btn',
                      onClick: () => setConfirmReset(true),
                    }, '清空统计'))
              : null,
          ),
          h('div', { className: 'ca-kpi-grid' },
            h('div', { className: 'ca-kpi' },
              h('span', { className: 'ca-kpi-label' }, '累计等效费用'),
              h('span', { className: 'ca-kpi-val' },
                (usage.totals.totalTokens || 0) > 0 && usage.totals.priced === false && !(usage.totals.estimatedUsd > 0)
                  ? '未定价'
                  : formatUsd(usage.totals.estimatedUsd)),
            ),
            h('div', { className: 'ca-kpi' },
              h('span', { className: 'ca-kpi-label' }, '今日等效费用'),
              h('span', { className: 'ca-kpi-val' },
                (usage.today.totalTokens || 0) > 0 && usage.today.priced === false && !(usage.today.estimatedUsd > 0)
                  ? '未定价'
                  : formatUsd(usage.today.estimatedUsd)),
            ),
            (usage.totals.creditsUsed || 0) > 0 ? h('div', { className: 'ca-kpi' },
              h('span', { className: 'ca-kpi-label' }, '累计实扣积分'),
              h('span', { className: 'ca-kpi-val' }, formatCredits(usage.totals.creditsUsed)),
            ) : h('div', { className: 'ca-kpi' },
              h('span', { className: 'ca-kpi-label' }, '累计总 Token'),
              h('span', { className: 'ca-kpi-val' }, formatTokens(usage.totals.totalTokens)),
            ),
            h('div', { className: 'ca-kpi' },
              h('span', { className: 'ca-kpi-label' }, (usage.today.creditsUsed || 0) > 0 ? '今日实扣积分' : '缓存命中率'),
              h('span', { className: 'ca-kpi-val' },
                (usage.today.creditsUsed || 0) > 0
                  ? formatCredits(usage.today.creditsUsed)
                  : (totalHitPct !== null ? `${totalHitPct}%` : '—')),
            ),
          ),

          // Per-Agent breakdown inside the usage card
          usage.agents.length > 0
            ? h('div', { className: 'ca-set-sublist' },
                h('div', { className: 'ca-cost-sec-title' }, '分 Agent 消耗'),
                usage.agents.map((a) => {
                  const hit = cacheHitPercent(a)
                  const info = AGENTS[a.agent] || AGENTS.native
                  return h('div', { key: a.agent, className: 'ca-agent-usage-row' },
                    h('div', { className: 'ca-agent-usage-left' },
                      h(AgentIcon, { runtime: a.agent, size: 15 }),
                      h('div', { className: 'ca-agent-usage-copy' },
                        h('span', { className: 'ca-agent-usage-name' }, info.name),
                        h('span', { className: 'ca-agent-usage-meta' },
                          `${a.requests || 0} 次调用 · 输入 ${formatTokens((a.inputTokens || 0) + (a.cacheReadTokens || 0) + (a.cacheWriteTokens || 0))} · 输出 ${formatTokens(a.outputTokens)}${hit !== null ? ` · 缓存 ${hit}%` : ''}`),
                      ),
                    ),
                    h('div', { className: 'ca-agent-usage-right' },
                      h('span', { className: 'ca-agent-usage-usd' },
                        (() => {
                          const usdText = a.priced === false && !(a.estimatedUsd > 0) ? '未定价' : formatUsd(a.estimatedUsd)
                          return (a.creditsUsed || 0) > 0 ? `${formatCredits(a.creditsUsed)} · ${usdText}` : usdText
                        })()),
                      h('span', { className: 'ca-agent-usage-tok' }, `${formatTokens(a.totalTokens)} tok`),
                    ),
                  )
                }),
              )
            : h('div', { className: 'ca-qcard-note' }, '尚无累计消耗记录；在任意会话完成一轮对话后将自动统计各 Agent 的 Token 与 API 等效费用。'),
        ),

        // 2. DeepSeek Account Balance Card (matches native 账号与余额)
        balance.status === 'ready' && (balance.wallets.length > 0 || balance.bonusWallets.length > 0)
          ? h('div', { className: 'ca-set-card' },
              h('div', { className: 'ca-set-card-head' },
                h('div', { className: 'ca-set-card-id' },
                  h(AgentIcon, { runtime: 'native', size: 16 }),
                  h('span', { className: 'ca-set-card-name' }, 'DeepSeek 账号余额'),
                ),
                balance.primaryText
                  ? h('span', { className: 'ca-set-bal-hero' }, balance.primaryText)
                  : null,
              ),
              h('div', { className: 'ca-set-bal-rows' },
                balance.wallets.map((w, i) =>
                  h('div', { key: `sw-${i}`, className: 'ca-bal-row' },
                    h('span', { className: 'ca-bal-label' }, `充值余额（${w.currency || 'CNY'}）`),
                    h('span', { className: 'ca-bal-val' }, formatWalletAmount(w) || '—'),
                  ),
                ),
                balance.bonusWallets.map((w, i) =>
                  h('div', { key: `sb-${i}`, className: 'ca-bal-row' },
                    h('span', { className: 'ca-bal-label' }, `赠送余额（${w.currency || 'CNY'}）`),
                    h('span', { className: 'ca-bal-val' }, formatWalletAmount(w) || '—'),
                  ),
                ),
              ),
            )
          : null,

        quotas.error && orderedCards.length === 0
          ? h('div', { className: 'ca-err-bar' }, quotas.error)
          : null,

        // 3. Per-CLI Live Subscription Quota Cards (clean single-column stack)
        orderedCards.length === 0 && quotas.status === 'loading'
          ? h('div', { className: 'ca-set-card ca-empty' }, '正在读取各本地 CLI 的订阅额度…')
          : orderedCards.map((card) =>
              h('div', { key: card.runtime, className: 'ca-set-card' },
                h('div', { className: 'ca-set-card-head' },
                  h('div', { className: 'ca-set-card-id' },
                    h(AgentIcon, { runtime: card.runtime, size: 16 }),
                    h('span', { className: 'ca-set-card-name' }, card.name),
                  ),
                  h('div', { className: 'ca-qcard-badges' },
                    card.plan && card.plan !== card.name
                      ? h('span', { className: 'ca-qcard-plan' }, card.plan)
                      : null,
                    card.credits
                      ? h('span', { className: 'ca-qcard-plan' }, `余 ${card.credits}`)
                      : null,
                  ),
                ),
                h(QuotaCardBody, { card }),
                card.runtime === 'minimax' ? h('div', { className: 'ca-set-advisor-row' },
                  h('span', { className: 'ca-bal-label' }, '默认顾问模型（Advisor）'),
                  h('select', {
                    className: 'ca-advisor-select',
                    style: { maxWidth: '240px' },
                    value: permState.minimaxAdvisor?.default || 'follow-local',
                    disabled: permState.saving,
                    onChange: (e) => {
                      void permissionStore.setMinimaxAdvisor({
                        advisor: e.target.value,
                        scope: 'default',
                      })
                    },
                  },
                    h('option', { value: 'follow-local' },
                      permState.localMinimaxAdvisor?.enabled && permState.localMinimaxAdvisor?.model
                        ? `跟随本地 (${String(permState.localMinimaxAdvisor.model).split('/').pop()})`
                        : '跟随本地配置'),
                    h('option', { value: 'off' }, '关闭顾问模型'),
                    h('option', { value: 'minimax/MiniMax-M4' }, 'MiniMax M4'),
                    h('option', { value: 'minimax/MiniMax-M3.1-Flash' }, 'MiniMax M3.1-Flash'),
                    h('option', { value: 'minimax/DeepSeek-Flash' }, 'MiniMax DeepSeek-Flash'),
                  ),
                ) : null,
              ),
            ),

        // 4. Per-Agent Native CLI Permission Defaults Card
        h('div', { className: 'ca-set-card' },
          h('div', { className: 'ca-set-card-head' },
            h('div', { className: 'ca-set-card-id' },
              h(ShieldIcon, { size: 16 }),
              h('span', { className: 'ca-set-card-name' }, '各 Agent 原生权限策略（全局默认）'),
            ),
            h('span', { className: 'ca-qcard-plan' }, '即时生效 · 可在对话栏按会话覆盖'),
          ),
          h('div', { className: 'ca-qcard-note' },
            '默认「跟随 DSH 权限」会自动把输入框左下角的 DSH 权限映射为各 CLI 的原生参数；以下仅展示当前已启用的 Agent，你也可以在对话栏权限菜单中按会话单独覆盖。'),
          h('div', { className: 'ca-set-sublist' },
            enabledRuntimeIds.length === 0
              ? h('div', { className: 'ca-qcard-note' }, '当前尚未启用任何外部 CLI Agent，可在上方「本地 CLI Agent 按需接入」中开启。')
              : enabledRuntimeIds.map((rt) => {
              const info = AGENTS[rt]
              const cat = permState.catalog?.[rt]
              const def = permState.defaults?.[rt] || { mode: 'follow-dsh' }
              const desc = describeAgentPermission(rt, def, cat, 'workspace-write', false)
              const codexSb = def.mode === 'custom'
                ? (def.sandbox || 'workspace-write')
                : (cat?.presets?.find(p => p.id === def.mode)?.sandbox || 'workspace-write')
              const codexAp = def.mode === 'custom'
                ? (def.approvalPolicy || 'on-request')
                : (cat?.presets?.find(p => p.id === def.mode)?.approvalPolicy || 'on-request')
              return h('div', { key: rt, className: 'ca-set-perm-row' },
                h('div', { className: 'ca-set-perm-head' },
                  h('div', { className: 'ca-agent-usage-left' },
                    h(AgentIcon, { runtime: rt, size: 15 }),
                    h('span', { className: 'ca-agent-usage-name' }, info.name),
                  ),
                  h('span', { className: 'ca-perm-flag' },
                    def.mode === 'follow-dsh' ? `跟随 DSH (${desc.flagsText})` : desc.flagsText),
                ),
                cat
                  ? h('div', { className: 'ca-effort-pills' },
                      cat.presets.map(p =>
                        h('button', {
                          key: p.id,
                          type: 'button',
                          title: `${p.desc} (${p.flagsText})`,
                          disabled: permState.saving,
                          className: `ca-effort-pill ${def.mode === p.id ? 'ca-effort-pill-on' : ''}`,
                          onClick: () => {
                            void permissionStore.setPermission({
                              runtime: rt,
                              mode: p.id,
                              scope: 'default',
                            })
                          },
                        }, p.shortLabel || p.label),
                      ),
                    )
                  : null,
                cat?.supportsCustomMatrix
                  ? h('div', { className: 'ca-set-perm-matrix' },
                      h('div', { className: 'ca-perm-matrix-row' },
                        h('span', { className: 'ca-perm-matrix-label' }, '沙箱'),
                        h('div', { className: 'ca-effort-pills' },
                          (cat.sandboxOptions || []).map(opt =>
                            h('button', {
                              key: opt.id,
                              type: 'button',
                              disabled: permState.saving,
                              className: `ca-effort-pill ${codexSb === opt.id ? 'ca-effort-pill-on' : ''}`,
                              onClick: () => {
                                void permissionStore.setPermission({
                                  runtime: 'codex',
                                  mode: 'custom',
                                  scope: 'default',
                                  sandbox: opt.id,
                                  approvalPolicy: codexAp,
                                })
                              },
                            }, opt.label),
                          ),
                        ),
                      ),
                      h('div', { className: 'ca-perm-matrix-row' },
                        h('span', { className: 'ca-perm-matrix-label' }, '审批'),
                        h('div', { className: 'ca-effort-pills' },
                          (cat.approvalOptions || []).map(opt =>
                            h('button', {
                              key: opt.id,
                              type: 'button',
                              disabled: permState.saving,
                              className: `ca-effort-pill ${codexAp === opt.id ? 'ca-effort-pill-on' : ''}`,
                              onClick: () => {
                                void permissionStore.setPermission({
                                  runtime: 'codex',
                                  mode: 'custom',
                                  scope: 'default',
                                  sandbox: codexSb,
                                  approvalPolicy: opt.id,
                                })
                              },
                            }, opt.label),
                          ),
                        ),
                      ),
                    )
                  : null,
              )
            }),
          ),
        ),

        // 5. DSH Built-in/Plugin Tools & MCP Manager -> All CLIs Bidirectional Bridge Card
        h('div', { className: 'ca-set-card' },
          h('div', { className: 'ca-set-card-head' },
            h('div', { className: 'ca-set-card-id' },
              h(AgentIcon, { runtime: 'native', size: 16 }),
              h('span', { className: 'ca-set-card-name' }, 'DSH 工具共享桥（插件工具 + MCP → 全部 CLI）'),
            ),
            h('div', { className: 'ca-qcard-badges' },
              h('span', { className: 'ca-qcard-plan' },
                mcpTools.bridgeEnabled ? `已桥接 ${mcpTools.totalTools} 个工具` : '已关闭'),
            ),
          ),
          h('div', { className: 'ca-qcard-note' },
            'DSH 内置插件工具、已安装的第三方 DSH 插件工具与 MCP 管理器中的外部服务器工具，都会通过 dsh-hub（直接暴露为 dsh__* + dsh_list_tools / dsh_call_tool）统一共享给全部已启用的本地 CLI Agent，无需逐个重复配置。'),
          (() => {
            const pluginTools = (mcpTools.tools || []).filter(t => t.source === 'plugin')
            if (pluginTools.length === 0) return null
            return h('div', { className: 'ca-set-sublist' },
              h('div', { className: 'ca-cost-sec-title' }, `已共享的 DSH 插件工具（${mcpTools.pluginToolCount || pluginTools.length}）`),
              h('div', { className: 'ca-plugin-tool-chips' },
                pluginTools.slice(0, 24).map(t =>
                  h('span', { key: t.name, className: 'ca-tool-chip', title: t.description || t.name }, t.name),
                ),
                pluginTools.length > 24
                  ? h('span', { className: 'ca-tool-chip' }, `+${pluginTools.length - 24}`)
                  : null,
              ),
            )
          })(),
          mcpTools.mcpServers.length > 0
            ? h('div', { className: 'ca-set-sublist' },
                h('div', { className: 'ca-cost-sec-title' }, `DSH MCP 管理器中的服务器（${mcpTools.mcpServers.length}）`),
                mcpTools.mcpServers.map((srv) => {
                  const ok = srv.state === 'connected' || srv.state === 'ready'
                  return h('div', { key: srv.name, className: 'ca-agent-usage-row' },
                    h('div', { className: 'ca-agent-usage-left' },
                      h('span', { className: `ca-mcp-dot ${ok ? 'ca-mcp-dot-ok' : 'ca-mcp-dot-idle'}` }),
                      h('div', { className: 'ca-agent-usage-copy' },
                        h('span', { className: 'ca-agent-usage-name' }, srv.name),
                        h('span', { className: 'ca-agent-usage-meta' },
                          `状态：${srv.state}${srv.toolCount > 0 ? ` · ${srv.toolCount} 个工具` : ''}`),
                      ),
                    ),
                    h('span', { className: 'ca-qcard-plan' }, srv.configured ? '已配置' : '插件注册'),
                  )
                }),
              )
            : h('div', { className: 'ca-qcard-note' },
                '当前 DSH MCP 管理器中暂无已启用的外部 MCP 服务器；在「插件 → 连接器」中导入或添加后将自动共享给全部 CLI Agent。'),
        ),

        // 6. Built-in AI Browser (Playwright + CDP) Settings Card
        aiBrowserStore && browserState ? h('div', { className: 'ca-set-card', 'data-ai-browser-settings': '' },
          h('div', { className: 'ca-set-card-head' },
            h('div', { className: 'ca-set-card-id' },
              h(BrowserSparkleIcon, { size: 16 }),
              h('span', { className: 'ca-set-card-name' }, '内置 AI 浏览器（Playwright + CDP）'),
            ),
            h('div', { className: 'ca-qcard-badges' },
              h('span', {
                className: `ca-rt-badge ${browserState.running ? 'ca-rt-badge-ok' : (browserState.state === 'error' || !browserState.installed ? 'ca-rt-badge-warn' : 'ca-rt-badge-muted')}`,
              }, browserState.stateLabel || (browserState.running ? '运行中' : (browserState.installed ? '已就绪 · 按需启动' : '未检测到浏览器'))),
            ),
          ),
          h('div', { className: 'ca-qcard-note' },
            '复用本机已安装的 Chrome / Edge / Chromium（无需 playwright install）。Playwright 负责自动等待、定位、表单、iframe、上传下载与结果验证；CDP 继续负责进程连接、60 FPS 投屏、虚拟鼠标、截图与网络/控制台诊断。DSH 原生与全部 CLI Agent 均可通过原生注册、dsh__* 桥与 Hub MCP 调用 browser_* 工具。'),
          h('div', { className: 'ca-ab-status-grid', 'data-ai-browser-status': '' },
            h('span', null, `运行状态：${browserState.stateLabel || (browserState.running ? '运行中' : '未启动')}`),
            h('span', null, `运行时间：${browserUptimeLabel}`),
            h('span', null, `标签页：${browserState.running ? (browserState.tabs?.length || 0) : 0} · 固定 ${(browserState.tabs || []).filter(tab => tab.pinned).length}`),
            h('span', null, `Profile：${browserState.temporaryProfile ? '临时（关闭即清除）' : '持久化'} · ${browserState.persistentProfile !== false ? 'Cookies / Storage 保留' : '不保留'}`),
            h('span', null, `空闲回收：${browserIdlePolicyLabel}${browserState.idleProtected ? ' · 当前受保护' : ''}`),
            h('span', null, `当前任务：${browserState.activeOperations || 0} 个执行中 · ${browserState.taskLeaseCount || 0} 个任务占用${browserState.downloadingCount ? ` · ${browserState.downloadingCount} 个下载中` : ''}`),
            browserState.lastError ? h('span', { className: 'ca-ab-status-error' }, `最近提示：${browserState.lastError}`) : null,
            browserState.restoreResult ? h('span', null, `上次恢复：成功 ${browserState.restoreResult.restored || 0} 个标签页${browserState.restoreResult.failedCount ? `，失败 ${browserState.restoreResult.failedCount} 个` : ''}`) : null,
          ),
          browserState.cjkFonts && browserState.cjkFonts.ok === false && browserState.cjkFonts.hint
            ? h('div', { className: 'ca-err-bar' }, browserState.cjkFonts.hint)
            : null,
          h('div', { className: 'ca-set-sublist' },
            h('div', { className: 'ca-rt-subrow ca-ab-set-path-row' },
              h('span', { className: 'ca-rt-path', title: browserState.executable || '未找到' },
                browserState.executable
                  ? `${browserState.browserName || 'Chromium'} · ${browserState.executable}`
                  : '未检测到本地浏览器可执行文件（Linux 可运行 sudo apt install -y chromium）'),
              h('button', {
                type: 'button',
                className: 'ca-rt-path-btn',
                onClick: () => {
                  if (editingBrowserPath) {
                    setEditingBrowserPath(false)
                  } else {
                    setBrowserPathDraft(browserState.config?.customExecutable || '')
                    setEditingBrowserPath(true)
                  }
                },
              }, editingBrowserPath ? '收起' : '配置路径'),
            ),
            editingBrowserPath ? h('div', { className: 'ca-rt-editor ca-ab-set-editor' },
              h('input', {
                type: 'text',
                className: 'ca-rt-input',
                value: browserPathDraft,
                placeholder: '留空自动检测，或填入 Chrome / Edge / Chromium 完整路径',
                onChange: (e) => setBrowserPathDraft(e.target.value),
              }),
              h('button', {
                type: 'button',
                className: 'ca-rt-save-btn',
                onClick: async () => {
                  await aiBrowserStore.updateConfig({ customExecutable: browserPathDraft.trim() })
                  setEditingBrowserPath(false)
                },
              }, '保存'),
            ) : null,

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '持久化登录态（Profile）'),
                h('span', { className: 'ca-agent-usage-meta' }, `当前数据目录：${browserState.dataDir || browserState.profileDir || '默认目录'}。关闭后改用临时 Profile（退出时删除）；不会删除原有持久化目录，重新开启后继续使用原数据。`),
              ),
              h('button', {
                type: 'button',
                role: 'switch',
                'aria-checked': Boolean(browserState.config?.persistProfile !== false),
                className: `ca-switch ${browserState.config?.persistProfile !== false ? 'ca-switch-on' : ''}`,
                onClick: () => void aiBrowserStore.updateConfig({ persistProfile: !(browserState.config?.persistProfile !== false) }),
              }, h('span', { className: 'ca-switch-thumb' })),
            ),

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '随 DSH 启动浏览器'),
                h('span', { className: 'ca-agent-usage-meta' }, 'DSH 启动后自动启动空闲的 Chromium；关闭时仍保持旧的按需启动行为。'),
              ),
              h('button', {
                type: 'button',
                role: 'switch',
                'aria-checked': Boolean(browserState.config?.startOnDshStart === true),
                className: `ca-switch ${browserState.config?.startOnDshStart === true ? 'ca-switch-on' : ''}`,
                onClick: () => void aiBrowserStore.updateConfig({ startOnDshStart: !(browserState.config?.startOnDshStart === true) }),
              }, h('span', { className: 'ca-switch-thumb' })),
            ),

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '异常退出后自动重启'),
                h('span', { className: 'ca-agent-usage-meta' }, 'Chromium 崩溃或 CDP 断开时按指数退避自动恢复，最多 5 次；用户主动停止不会触发。关闭后下一次工具调用仍可手动启动。'),
              ),
              h('button', {
                type: 'button',
                role: 'switch',
                'aria-checked': Boolean(browserState.config?.autoRestartOnCrash !== false),
                className: `ca-switch ${browserState.config?.autoRestartOnCrash !== false ? 'ca-switch-on' : ''}`,
                onClick: () => void aiBrowserStore.updateConfig({ autoRestartOnCrash: !(browserState.config?.autoRestartOnCrash !== false) }),
              }, h('span', { className: 'ca-switch-thumb' })),
            ),

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '重启后恢复上次打开的标签页'),
                h('span', { className: 'ca-agent-usage-meta' }, '仅恢复持久化 Profile 中标签页的地址、顺序、所有者与固定状态；不重放提交/支付等操作，也不恢复已丢失的页面 JavaScript 内存状态或临时 Profile。'),
              ),
              h('button', {
                type: 'button',
                role: 'switch',
                'aria-checked': Boolean(browserState.config?.restoreTabs !== false),
                className: `ca-switch ${browserState.config?.restoreTabs !== false ? 'ca-switch-on' : ''}`,
                onClick: () => void aiBrowserStore.updateConfig({ restoreTabs: !(browserState.config?.restoreTabs !== false) }),
              }, h('span', { className: 'ca-switch-thumb' })),
            ),

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '虚拟鼠标动效'),
                h('span', { className: 'ca-agent-usage-meta' }, '在侧栏实时画面上播放 60 FPS 弧线光标、目标框与点击波纹'),
              ),
              h('button', {
                type: 'button',
                role: 'switch',
                'aria-checked': Boolean(browserState.config?.animationsEnabled !== false),
                className: `ca-switch ${browserState.config?.animationsEnabled !== false ? 'ca-switch-on' : ''}`,
                onClick: () => void aiBrowserStore.updateConfig({ animationsEnabled: !(browserState.config?.animationsEnabled !== false) }),
              }, h('span', { className: 'ca-switch-thumb' })),
            ),

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, 'AI 操作时自动展开右侧栏'),
                h('span', { className: 'ca-agent-usage-meta' }, '调用 browser_open 或请求人工接管时自动弹出浏览器面板'),
              ),
              h('button', {
                type: 'button',
                role: 'switch',
                'aria-checked': Boolean(browserState.config?.autoOpenSidebar !== false),
                className: `ca-switch ${browserState.config?.autoOpenSidebar !== false ? 'ca-switch-on' : ''}`,
                onClick: () => void aiBrowserStore.updateConfig({ autoOpenSidebar: !(browserState.config?.autoOpenSidebar !== false) }),
              }, h('span', { className: 'ca-switch-thumb' })),
            ),

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '代理设置（自动绕过本机与 Tailscale）'),
                h('span', { className: 'ca-agent-usage-meta' }, (() => {
                  const p = browserState.proxy
                  if (!p) return '当前生效：自动探测环境变量 / 系统代理'
                  if (p.mode === 'direct') return '当前生效：强制直连（--no-proxy-server）'
                  if (p.mode === 'manual') {
                    return p.server ? `当前生效：手动 · ${p.server}` : '当前生效：未填写代理地址（点击保存后生效）'
                  }
                  if (p.server) {
                    const src = p.source === 'env'
                      ? '环境变量'
                      : (p.source === 'windows-system'
                          ? 'Windows 系统代理'
                          : (p.source === 'linux-system' ? 'Linux 系统代理' : '自动'))
                    return `当前生效：${src} · ${p.server}`
                  }
                  return '当前生效：未检测到代理（跟随系统默认）'
                })()),
              ),
              h('select', {
                className: 'ca-advisor-select ca-ab-idle-select',
                value: browserState.config?.proxyMode || 'auto',
                onChange: (e) => {
                  const nextMode = e.target.value
                  if (nextMode === 'manual') {
                    setProxyServerDraft(browserState.config?.proxyServer || browserState.proxy?.server || '')
                  }
                  void aiBrowserStore.updateConfig({ proxyMode: nextMode })
                },
              },
                h('option', { value: 'auto' }, '自动'),
                h('option', { value: 'manual' }, '手动指定'),
                h('option', { value: 'direct' }, '强制直连'),
              ),
            ),

            (browserState.config?.proxyMode === 'manual') ? h('div', { className: 'ca-rt-editor ca-ab-set-editor' },
              h('input', {
                type: 'text',
                className: 'ca-rt-input',
                value: proxyServerDraft,
                placeholder: '如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891',
                onChange: (e) => setProxyServerDraft(e.target.value),
              }),
              h('button', {
                type: 'button',
                className: 'ca-rt-save-btn',
                onClick: () => void aiBrowserStore.updateConfig({
                  proxyMode: 'manual',
                  proxyServer: proxyServerDraft.trim(),
                }),
              }, '保存'),
            ) : null,

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '空闲自动回收策略'),
                h('span', { className: 'ca-agent-usage-meta' }, '“永不回收”会直接保持 Chromium 运行，即使没有客户端连接、侧栏关闭或数小时无操作；任务占用与人工接管期间也不会回收。'),
              ),
              h('select', {
                className: 'ca-advisor-select ca-ab-idle-select',
                value: customIdleMode ? 'custom' : String(browserIdleValue),
                onChange: (e) => {
                  const raw = e.target.value
                  if (raw === 'custom') {
                    setCustomIdleMode(true)
                    setIdleCustomMinutes(String(browserIdleValue))
                    return
                  }
                  setCustomIdleMode(false)
                  void aiBrowserStore.updateConfig({ idleTimeoutMinutes: Number(raw) })
                },
              },
                h('option', { value: '5' }, '5 分钟'),
                h('option', { value: '15' }, '15 分钟'),
                h('option', { value: '30' }, '30 分钟'),
                h('option', { value: '60' }, '1 小时'),
                h('option', { value: '240' }, '4 小时'),
                h('option', { value: '720' }, '12 小时'),
                h('option', { value: '1440' }, '24 小时'),
                h('option', { value: '0' }, '永不回收（常驻）'),
                h('option', { value: 'custom' }, '自定义时间…'),
              ),
            ),

            customIdleMode ? h('div', { className: 'ca-rt-editor ca-ab-set-editor' },
              h('input', {
                type: 'number',
                min: 1,
                max: 525600,
                className: 'ca-rt-input',
                value: idleCustomMinutes,
                placeholder: '自定义空闲分钟数（1–525600）',
                onChange: (e) => setIdleCustomMinutes(e.target.value),
              }),
              h('button', {
                type: 'button',
                className: 'ca-rt-save-btn',
                onClick: () => {
                  const minutes = Number(idleCustomMinutes)
                  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 525600) {
                    setPackageError('自定义空闲回收时间需为 1–525600 分钟。')
                    return
                  }
                  setPackageError('')
                  void aiBrowserStore.updateConfig({ idleTimeoutMinutes: Math.round(minutes) })
                },
              }, '保存'),
            ) : null,

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '浏览器权限模式'),
                h('span', { className: 'ca-agent-usage-meta' }, browserState.config?.permissionMode === 'daily'
                  ? '日常模式：Host 执行层禁止页面 JS 执行与诊断日志读取，禁止 AI 向密码/验证码/支付等敏感字段输入；上传、覆盖保存及风险点击走 DSH 审批。'
                  : '开发模式（兼容旧配置）：允许 browser_inspect 执行页面 JS 并读取脱敏后的 Console/Network，便于前端调试；仍不返回密码字段值。'),
              ),
              h('select', {
                className: 'ca-advisor-select ca-ab-idle-select',
                value: browserState.config?.permissionMode === 'daily' ? 'daily' : 'developer',
                onChange: (e) => void aiBrowserStore.updateConfig({ permissionMode: e.target.value }),
              },
                h('option', { value: 'developer' }, '开发模式'),
                h('option', { value: 'daily' }, '日常使用模式'),
              ),
            ),

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '下载目录'),
                h('span', { className: 'ca-agent-usage-meta' }, '页面下载自动保存到此目录；同名文件自动追加 “(1)” 等序号，不静默覆盖。下载文件不会自动执行。'),
              ),
            ),
            h('div', { className: 'ca-rt-editor ca-ab-set-editor' },
              h('input', {
                type: 'text',
                className: 'ca-rt-input',
                value: downloadDirDraft,
                placeholder: '服务器上可写的下载目录绝对路径',
                onChange: (e) => setDownloadDirDraft(e.target.value),
              }),
              h('button', {
                type: 'button',
                className: 'ca-rt-save-btn',
                onClick: () => void aiBrowserStore.updateConfig({ downloadDir: downloadDirDraft.trim() }),
              }, '保存目录'),
            ),

            h('div', { className: 'ca-ab-set-row' },
              h('div', { className: 'ca-agent-usage-copy' },
                h('span', { className: 'ca-agent-usage-name' }, '额外允许访问的工作区'),
                h('span', { className: 'ca-agent-usage-meta' }, '每行一个服务器绝对目录。上传只读取当前会话工作区、这里配置的目录与下载目录；路径穿越和符号链接逃逸会被拒绝。'),
              ),
            ),
            h('div', { className: 'ca-rt-editor ca-ab-set-editor' },
              h('textarea', {
                className: 'ca-rt-input ca-ab-set-textarea',
                rows: 2,
                value: allowedRootsDraft,
                placeholder: '例如：\n/srv/project-a\nD:\\files\\shared',
                onChange: (e) => setAllowedRootsDraft(e.target.value),
              }),
              h('button', {
                type: 'button',
                className: 'ca-rt-save-btn',
                onClick: () => void aiBrowserStore.updateConfig({
                  allowedFileRoots: allowedRootsDraft.split(/[\r\n,]+/).map(v => v.trim()).filter(Boolean),
                }),
              }, '保存工作区'),
            ),

            h('div', { className: 'ca-ab-data-box', 'data-ai-browser-data-management': '' },
              h('div', { className: 'ca-agent-usage-name' }, '浏览器数据管理'),
              h('div', { className: 'ca-agent-usage-meta' },
                `持久化：${browserState.persistentProfile !== false ? '已开启' : '已关闭'} · 当前为${browserState.temporaryProfile ? '临时 Profile（退出即删除）' : '持久化 Profile'} · 数据目录：${browserState.dataDir || (browserState.persistentProfile !== false ? browserState.profileDir : '临时目录（启动后显示）')}`),
              h('div', { className: 'ca-agent-usage-meta' }, '清除网站数据不会读取或展示 Cookie/令牌内容，只按域名删除该站及其子域的 Cookies 与当前源存储；网站是否仍处于登录状态由网站自身判断。'),
              h('div', { className: 'ca-rt-editor ca-ab-set-editor' },
                h('input', {
                  type: 'text',
                  className: 'ca-rt-input',
                  value: clearSiteDraft,
                  placeholder: '输入要清除数据的网站，例如 https://example.com',
                  onChange: (e) => { setClearSiteDraft(e.target.value); setConfirmClearSite(false) },
                }),
                confirmClearSite
                  ? h(React.Fragment, null,
                      h('button', {
                        type: 'button',
                        className: 'ca-set-danger-btn',
                        disabled: !clearSiteDraft.trim(),
                        onClick: () => {
                          const site = clearSiteDraft.trim()
                          setConfirmClearSite(false)
                          void aiBrowserStore.clearSiteData(site, true)
                        },
                      }, '确认清除该网站'),
                      h('button', { type: 'button', className: 'ca-refresh-btn', onClick: () => setConfirmClearSite(false) }, '取消'),
                    )
                  : h('button', {
                      type: 'button',
                      className: 'ca-rt-path-btn',
                      disabled: !clearSiteDraft.trim(),
                      onClick: () => setConfirmClearSite(true),
                    }, '清除指定网站数据…'),
              ),
              confirmClearSite ? h('div', { className: 'ca-ab-danger-note' }, `将不可恢复地清除 ${clearSiteDraft.trim()} 的 Cookies、LocalStorage、IndexedDB、缓存与 Service Worker。请再次确认。`) : null,
            ),

            h('div', { className: 'ca-ab-set-actions' },
              browserState.running
                ? h(React.Fragment, null,
                    h('button', {
                      type: 'button',
                      className: 'ca-rt-path-btn',
                      onClick: () => void aiBrowserStore.action('restart'),
                    }, '手动重启'),
                    h('button', {
                      type: 'button',
                      className: 'ca-rt-path-btn',
                      onClick: () => void aiBrowserStore.action('stop'),
                    }, '停止后台浏览器'),
                  )
                : h('button', {
                    type: 'button',
                    className: 'ca-rt-path-btn',
                    disabled: !browserState.installed,
                    onClick: () => void aiBrowserStore.action('start'),
                  }, '启动预热'),
              h('button', {
                type: 'button',
                className: 'ca-set-danger-btn',
                onClick: () => setConfirmClearProfile(true),
              }, '清空全部浏览器数据…'),
            ),
            confirmClearProfile ? h('div', { className: 'ca-ab-danger-note' },
              '将停止浏览器并不可恢复地删除整个持久化 Profile 目录与标签页状态文件（不会删除配置或已下载文件）。此操作需要再次确认。',
              h('div', { style: { display: 'flex', gap: '6px', marginTop: '6px' } },
                h('button', {
                  type: 'button',
                  className: 'ca-set-danger-btn',
                  onClick: () => { setConfirmClearProfile(false); void aiBrowserStore.clearProfile(true) },
                }, '确认清空全部数据（不可恢复）'),
                h('button', { type: 'button', className: 'ca-refresh-btn', onClick: () => setConfirmClearProfile(false) }, '取消'),
              ),
            ) : null,
          ),
        ) : null,
      )
    }

    // ------------------------------------------------------------------------
    // Surface 6: Subagent Panel CLI Brand Status Icon
    // (`conversation.session.panel.activity.item.status`, key: 'subagents')
    // ------------------------------------------------------------------------

    function SubagentPanelItemStatus({ itemId, status, sessionsList }) {
      const runtime = React.useSyncExternalStore(
        React.useCallback(fn => sessionsList.subscribe(fn), [sessionsList]),
        React.useCallback(() => {
          const snap = sessionsList.getSnapshot()
          const proj = snap?.projectionsBySession?.[itemId]?.values ?? snap?.byId?.[itemId]?.projectionValues
          const fromBinding = proj?.[BINDING_PROJECTION_KEY]?.activeRuntime
          if (typeof fromBinding === 'string' && AGENTS[fromBinding]) return fromBinding
          return runtimeFromModelProjection(proj?.[MODEL_PROJECTION_KEY])
        }, [sessionsList, itemId]),
      )

      if (runtime) {
        return h('span', {
          className: `ca-sub-status-brand ca-sub-status-${status || 'inactive'}`,
          title: AGENTS[runtime]?.name || runtime,
        },
          h(AgentIcon, { runtime, size: 13 }),
          status === 'running' ? h('span', { className: 'ca-sub-live-dot' }) : null,
        )
      }

      if (status === 'running') {
        return h('span', { className: 'ca-busy-dot', 'aria-hidden': 'true' })
      }
      const cls = status === 'done'
        ? 'ca-mcp-dot ca-mcp-dot-ok'
        : (status === 'failed' || status === 'attention' ? 'ca-mcp-dot ca-mcp-dot-err' : 'ca-mcp-dot ca-mcp-dot-idle')
      return h('span', { className: cls, 'aria-hidden': 'true' })
    }

    const AI_BROWSER_TAB_ID = 'dsh-agents-hub/ai-browser'
    const AI_BROWSER_KIND = 'dsh-agents-hub.ai-browser'
    const AI_BROWSER_TOOLS = [
      'browser_open', 'browser_snapshot', 'browser_click', 'browser_type',
      'browser_press', 'browser_scroll', 'browser_screenshot', 'browser_tabs',
      'browser_inspect', 'browser_wait_for_human', 'browser_wait', 'browser_hover',
      'browser_select', 'browser_check', 'browser_drag', 'browser_navigate',
      'browser_dialog', 'browser_upload', 'browser_download', 'browser_task',
    ]

    function BrowserSparkleIcon({ size = 15, className = '' }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.85,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        className: `ca-icon ${className}`.trim(),
        'aria-hidden': 'true',
      },
        h('circle', { cx: 12, cy: 12, r: 9 }),
        h('path', { d: 'M3.6 9h16.8M3.6 15h16.8' }),
        h('path', { d: 'M12 3a14 14 0 0 0 0 18M12 3a14 14 0 0 1 0 18' }),
      )
    }

    function createAiBrowserStore(ctx) {
      let state = {
        running: false,
        installed: false,
        executable: '',
        browserName: '',
        platform: '',
        isContainer: false,
        cjkFonts: { ok: true, hint: '' },
        profileDir: '',
        config: {
          customExecutable: '',
          persistProfile: true,
          animationsEnabled: true,
          autoOpenSidebar: true,
          idleTimeoutMinutes: 15,
          startOnDshStart: false,
          autoRestartOnCrash: true,
          restoreTabs: true,
          permissionMode: 'developer',
          downloadDir: '',
          allowedFileRoots: [],
        },
        state: 'stopped',
        stateLabel: '已停止',
        resident: false,
        restoring: false,
        startedAt: null,
        uptimeMs: 0,
        persistentProfile: true,
        temporaryProfile: false,
        profilePersisted: true,
        dataDir: '',
        downloadDir: '',
        permissionMode: 'developer',
        idleTimeoutMinutes: 15,
        nextIdleAt: null,
        idleProtected: false,
        activeOperations: 0,
        taskLeaseCount: 0,
        downloadingCount: 0,
        leases: [],
        restoreResult: null,
        pendingDialog: null,
        viewport: { width: 1280, height: 800 },
        tabs: [],
        activeTabId: null,
        humanWait: null,
        autoOpen: null,
        frame: null,
        lastError: null,
        stateSeq: 0,
        frameSeq: 0,
        eventSeq: 0,
        localAnimationsEnabled: true,
      }
      const listeners = new Set()
      const animListeners = new Set()
      let viewerCount = 0
      let pollRunning = false
      let pollAbort = false
      let bgTimer = null
      let lastObservedAutoOpenSeq = 0
      let autoOpenBaselineReady = false
      let autoOpenHandler = null

      const emit = () => {
        for (const fn of listeners) {
          try { fn() } catch { /* ignore */ }
        }
      }

      const emitAnimEvents = (events) => {
        if (!Array.isArray(events) || events.length === 0) return
        for (const fn of animListeners) {
          try { fn(events) } catch { /* ignore */ }
        }
      }

      const mergeStatus = (status, frame = undefined, events = undefined) => {
        if (!status || typeof status !== 'object') return
        const nextAutoOpenSeq = Number(status.autoOpen?.seq || 0)
        const shouldAutoOpen = autoOpenBaselineReady && nextAutoOpenSeq > lastObservedAutoOpenSeq
        if (nextAutoOpenSeq > lastObservedAutoOpenSeq) {
          lastObservedAutoOpenSeq = nextAutoOpenSeq
        }
        if (!autoOpenBaselineReady) autoOpenBaselineReady = true
        state = {
          ...state,
          ...status,
          config: { ...state.config, ...(status.config || {}) },
          viewport: status.viewport || state.viewport,
          tabs: Array.isArray(status.tabs) ? status.tabs : [],
          frame: status.running && (frame ?? state.frame)?.tabId === status.activeTabId
            ? (frame ?? state.frame) : null,
          localAnimationsEnabled: typeof status.config?.animationsEnabled === 'boolean'
            ? status.config.animationsEnabled
            : state.localAnimationsEnabled,
        }
        if (Array.isArray(events) && events.length > 0) emitAnimEvents(events)
        emit()
        if (shouldAutoOpen && typeof autoOpenHandler === 'function') {
          try { autoOpenHandler(status.autoOpen) } catch { /* ignore */ }
        }
      }

      const callRpc = async (method, args = {}) => {
        const rpc = ctx.connection?.rpc
        if (!rpc || typeof rpc.call !== 'function') return null
        return await rpc.call('/api', method, { args })
      }

      const loadStatus = async () => {
        try {
          const resp = await callRpc('cliAgents/browserStatus', {})
          if (resp?.ok && resp.value) {
            mergeStatus(resp.value)
          }
        } catch { /* ignore */ }
      }

      const runViewerLoop = async () => {
        if (pollRunning) return
        pollRunning = true
        while (viewerCount > 0 && !pollAbort) {
          try {
            const resp = await callRpc('cliAgents/browserPoll', {
              lastFrameSeq: state.frameSeq || 0,
              lastEventSeq: state.eventSeq || 0,
              lastStateSeq: state.stateSeq || 0,
              waitMs: 1200,
              includeFrame: true,
            })
            if (resp?.ok && resp.value) {
              const { status, frame, events } = resp.value
              mergeStatus(status, frame || undefined, events)
              if (state.lastError) {
                state = { ...state, lastError: null }
                emit()
              }
            } else {
              await new Promise(r => setTimeout(r, 600))
            }
          } catch {
            await new Promise(r => setTimeout(r, 1000))
          }
        }
        pollRunning = false
      }

      const startViewer = () => {
        viewerCount += 1
        pollAbort = false
        if (viewerCount === 1) {
          void runViewerLoop()
        }
        return () => {
          viewerCount = Math.max(0, viewerCount - 1)
          if (viewerCount === 0) pollAbort = true
        }
      }

      const startAutoOpenWatcher = (handler) => {
        autoOpenHandler = handler
        void loadStatus()
        if (bgTimer) clearInterval(bgTimer)
        bgTimer = setInterval(() => {
          if (viewerCount > 0 || document.visibilityState !== 'visible') return
          void loadStatus()
        }, 2500)
        return () => {
          autoOpenHandler = null
          if (bgTimer) {
            clearInterval(bgTimer)
            bgTimer = null
          }
        }
      }

      const action = async (act, url, tabId) => {
        try {
          state = { ...state, lastError: null }
          emit()
          const resp = await callRpc('cliAgents/browserAction', { action: act, url, tabId })
          if (resp?.ok && resp.value) {
            mergeStatus(resp.value, act === 'stop' ? null : undefined)
            return resp.value
          }
          const msg = resp?.error?.message || '浏览器操作失败'
          state = { ...state, lastError: msg }
          emit()
        } catch (err) {
          state = { ...state, lastError: err instanceof Error ? err.message : String(err) }
          emit()
        }
        return null
      }

      const sendInput = async (payload) => {
        try {
          if (!state.frame?.tabId) return
          await callRpc('cliAgents/browserInput', { ...payload, tabId: state.frame.tabId })
        } catch { /* ignore */ }
      }

      const updateConfig = async (patch) => {
        try {
          const resp = await callRpc('cliAgents/browserConfig', { patch })
          if (resp?.ok && resp.value) {
            mergeStatus(resp.value)
          }
        } catch (err) {
          state = { ...state, lastError: err instanceof Error ? err.message : String(err) }
          emit()
        }
      }

      const resolveHuman = async (resolution = 'continued') => {
        try {
          const resp = await callRpc('cliAgents/browserResolveHuman', { resolution })
          if (resp?.ok && resp.value?.status) {
            mergeStatus(resp.value.status)
          } else {
            await loadStatus()
          }
        } catch { /* ignore */ }
      }

      const clearProfile = async (confirm = false) => {
        try {
          const resp = await callRpc('cliAgents/browserClearProfile', { confirm: confirm === true })
          if (resp?.ok && resp.value?.status) {
            mergeStatus(resp.value.status, null)
          } else {
            const msg = resp?.error?.message || '清空浏览器数据失败'
            state = { ...state, lastError: msg }
            emit()
          }
        } catch (err) {
          state = { ...state, lastError: err instanceof Error ? err.message : String(err) }
          emit()
        }
      }

      const clearSiteData = async (site, confirm = false) => {
        try {
          const resp = await callRpc('cliAgents/browserClearSiteData', { site, confirm: confirm === true })
          if (resp?.ok && resp.value?.status) {
            mergeStatus(resp.value.status)
            return resp.value
          }
          const msg = resp?.error?.message || '清除网站数据失败'
          state = { ...state, lastError: msg }
          emit()
        } catch (err) {
          state = { ...state, lastError: err instanceof Error ? err.message : String(err) }
          emit()
        }
        return null
      }

      return {
        getSnapshot: () => state,
        subscribe: (fn) => { listeners.add(fn); return () => { listeners.delete(fn) } },
        subscribeAnim: (fn) => { animListeners.add(fn); return () => { animListeners.delete(fn) } },
        loadStatus,
        startViewer,
        startAutoOpenWatcher,
        action,
        sendInput,
        updateConfig,
        resolveHuman,
        clearProfile,
        clearSiteData,
      }
    }

    function computeImageDrawRect(canvasW, canvasH, srcW, srcH) {
      if (!canvasW || !canvasH || !srcW || !srcH) {
        return { x: 0, y: 0, w: canvasW, h: canvasH, scale: 1 }
      }
      const scale = Math.min(canvasW / srcW, canvasH / srcH)
      const w = srcW * scale
      const h = srcH * scale
      const x = (canvasW - w) / 2
      const y = (canvasH - h) / 2
      return { x, y, w, h, scale }
    }

    function AiBrowserTitle() {
      return h(React.Fragment, null,
        h(BrowserSparkleIcon, { size: 13 }),
        h('span', { style: { marginLeft: '5px' } }, 'AI 浏览器'),
      )
    }

    function AiBrowserBody({ aiBrowserStore, useTabInfo }) {
      const state = useStore(aiBrowserStore)
      const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : null
      const visible = tabInfo?.tab?.visible !== false

      const activeTab = React.useMemo(
        () => state.tabs.find(t => t.id === state.activeTabId) || state.tabs[0] || null,
        [state.tabs, state.activeTabId],
      )

      const [urlInput, setUrlInput] = React.useState('https://')
      const [editingUrl, setEditingUrl] = React.useState(false)
      const [showMobileKeys, setShowMobileKeys] = React.useState(false)
      const [mobileText, setMobileText] = React.useState('')

      const stageRef = React.useRef(null)
      const screenCanvasRef = React.useRef(null)
      const animCanvasRef = React.useRef(null)
      const drawRectRef = React.useRef({ x: 0, y: 0, w: 0, h: 0, scale: 1, vpW: 1280, vpH: 800 })
      const imgObjRef = React.useRef(null)
      const lastDrawnSeqRef = React.useRef(0)

      // Animation state held in mutable ref for silky 60 FPS rendering (zero React re-renders!)
      const animRef = React.useRef({
        enabled: true,
        reducedMotion: false,
        cursor: { x: 640, y: 400, targetX: 640, targetY: 400, startX: 640, startY: 400, ctrlX: 640, ctrlY: 400, moveStart: 0, moveDur: 340, visible: false, opacity: 0, bounce: 0, label: '', labelUntil: 0 },
        trail: [],
        spotlight: null, // { rect, until, createdAt }
        ripples: [], // { x, y, createdAt, button, double }
        scrollHint: null, // { direction, createdAt }
        scanBeam: null, // { createdAt }
        humanSuppressedUntil: 0,
      })

      React.useEffect(() => {
        animRef.current.enabled = state.config?.animationsEnabled !== false
        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
          animRef.current.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        }
      }, [state.config?.animationsEnabled])

      React.useEffect(() => {
        if (!visible) return
        return aiBrowserStore.startViewer()
      }, [aiBrowserStore, visible])

      React.useEffect(() => {
        if (editingUrl) return
        if (activeTab?.url && activeTab.url !== 'about:blank') {
          setUrlInput(activeTab.url)
        }
      }, [activeTab?.url, editingUrl])

      // Render incoming Screencast frame onto bottom `<canvas>`
      const paintLatestFrame = React.useCallback(() => {
        const canvas = screenCanvasRef.current
        const stage = stageRef.current
        if (!canvas || !stage) return
        const rect = stage.getBoundingClientRect()
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const cw = Math.max(1, Math.round(rect.width))
        const ch = Math.max(1, Math.round(rect.height))
        if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
          canvas.width = Math.round(cw * dpr)
          canvas.height = Math.round(ch * dpr)
        }
        const ctx2d = canvas.getContext('2d')
        if (!ctx2d) return
        ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx2d.clearRect(0, 0, cw, ch)

        const img = imgObjRef.current
        if (!img || !img.complete || !img.naturalWidth) return
        const vpW = state.viewport?.width || img.naturalWidth
        const vpH = state.viewport?.height || img.naturalHeight
        const dr = computeImageDrawRect(cw, ch, vpW, vpH)
        drawRectRef.current = { ...dr, vpW, vpH }
        ctx2d.drawImage(img, dr.x, dr.y, dr.w, dr.h)
      }, [state.viewport?.width, state.viewport?.height])

      React.useEffect(() => {
        const frame = state.frame
        if (!frame?.data) {
          imgObjRef.current = null
          return
        }
        if (frame.seq === lastDrawnSeqRef.current) return
        const img = new Image()
        img.onload = () => {
          lastDrawnSeqRef.current = frame.seq
          imgObjRef.current = img
          paintLatestFrame()
        }
        img.src = `data:${frame.mimeType || 'image/jpeg'};base64,${frame.data}`
        return () => { img.onload = null }
      }, [state.frame, paintLatestFrame])

      React.useEffect(() => {
        const stage = stageRef.current
        if (!stage || typeof ResizeObserver !== 'function') return
        const ro = new ResizeObserver(() => paintLatestFrame())
        ro.observe(stage)
        return () => ro.disconnect()
      }, [paintLatestFrame])

      // Subscribe to real-time AI pointer animation events
      React.useEffect(() => {
        return aiBrowserStore.subscribeAnim((events) => {
          const a = animRef.current
          const now = performance.now()
          for (const ev of events) {
            if (ev.type === 'idle') {
              a.cursor.visible = false
              a.cursor.label = ''
              a.spotlight = null
              continue
            }
            if (!a.enabled || a.reducedMotion) continue
            if (ev.type === 'highlight' && ev.rect) {
              a.spotlight = { rect: ev.rect, createdAt: now, until: now + 1400 }
            } else if (ev.type === 'move') {
              const sx = typeof ev.fromX === 'number' ? ev.fromX : a.cursor.x
              const sy = typeof ev.fromY === 'number' ? ev.fromY : a.cursor.y
              const tx = Number(ev.x) || 640
              const ty = Number(ev.y) || 400
              const dx = tx - sx
              const dy = ty - sy
              const dist = Math.hypot(dx, dy)
              const arc = Math.min(84, Math.max(18, dist * 0.22))
              a.cursor.startX = sx
              a.cursor.startY = sy
              a.cursor.targetX = tx
              a.cursor.targetY = ty
              a.cursor.ctrlX = (sx + tx) / 2 + (dy >= 0 ? arc : -arc) * 0.55
              a.cursor.ctrlY = (sy + ty) / 2 - arc * 0.65
              a.cursor.moveStart = now
              a.cursor.moveDur = Math.min(520, Math.max(240, 220 + dist * 0.28))
              a.cursor.visible = true
              a.cursor.label = ev.label || ''
              a.cursor.labelUntil = now + 2200
              if (ev.rect) a.spotlight = { rect: ev.rect, createdAt: now, until: now + 1400 }
            } else if (ev.type === 'click') {
              a.cursor.x = Number(ev.x) || a.cursor.targetX
              a.cursor.y = Number(ev.y) || a.cursor.targetY
              a.cursor.visible = true
              a.cursor.bounce = now
              a.cursor.label = ev.label || ''
              a.cursor.labelUntil = now + 1900
              a.ripples.push({
                x: a.cursor.x,
                y: a.cursor.y,
                createdAt: now,
                button: ev.button || 'left',
                double: Number(ev.clickCount) >= 2,
              })
              if (ev.rect) a.spotlight = { rect: ev.rect, createdAt: now, until: now + 1100 }
            } else if (ev.type === 'type') {
              if (ev.rect) a.spotlight = { rect: ev.rect, createdAt: now, until: now + 1500 }
              a.cursor.label = ev.label || '输入中…'
              a.cursor.labelUntil = now + 1800
              a.cursor.visible = true
            } else if (ev.type === 'scroll') {
              a.scrollHint = { direction: ev.direction || 'down', createdAt: now }
            } else if (ev.type === 'scan') {
              a.scanBeam = { createdAt: now }
            }
          }
        })
      }, [aiBrowserStore])

      // 60 FPS Virtual AI Pointer Overlay Loop (`requestAnimationFrame`)
      React.useEffect(() => {
        if (!visible) return
        let rafId = 0

        const easeOutCubic = t => 1 - Math.pow(1 - t, 3)

        const drawFrame = (now) => {
          rafId = requestAnimationFrame(drawFrame)
          const canvas = animCanvasRef.current
          const stage = stageRef.current
          if (!canvas || !stage) return
          const rect = stage.getBoundingClientRect()
          const dpr = Math.min(window.devicePixelRatio || 1, 2)
          const cw = Math.max(1, Math.round(rect.width))
          const ch = Math.max(1, Math.round(rect.height))
          if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
            canvas.width = Math.round(cw * dpr)
            canvas.height = Math.round(ch * dpr)
          }
          const g = canvas.getContext('2d')
          if (!g) return
          g.setTransform(dpr, 0, 0, dpr, 0, 0)
          g.clearRect(0, 0, cw, ch)

          const a = animRef.current
          if (!a.enabled || a.reducedMotion) return
          const dr = drawRectRef.current
          const suppressed = now < a.humanSuppressedUntil
          const toX = vx => dr.x + vx * dr.scale
          const toY = vy => dr.y + vy * dr.scale

          // 1. Snapshot Scan Light Beam
          if (a.scanBeam) {
            const p = (now - a.scanBeam.createdAt) / 760
            if (p >= 1) {
              a.scanBeam = null
            } else {
              const sy = dr.y + dr.h * p
              const grad = g.createLinearGradient(0, sy - 42, 0, sy + 6)
              grad.addColorStop(0, 'rgba(77,107,254,0)')
              grad.addColorStop(0.82, 'rgba(77,107,254,0.16)')
              grad.addColorStop(1, 'rgba(56,189,248,0.52)')
              g.fillStyle = grad
              g.fillRect(dr.x, Math.max(dr.y, sy - 42), dr.w, Math.min(48, dr.y + dr.h - sy + 42))
            }
          }

          // 2. Target Element Spotlight Box
          if (a.spotlight && !suppressed) {
            const rem = a.spotlight.until - now
            if (rem <= 0) {
              a.spotlight = null
            } else {
              const alpha = Math.min(1, rem / 320) * Math.min(1, (now - a.spotlight.createdAt) / 120)
              const r = a.spotlight.rect
              const bx = toX(r.x) - 3
              const by = toY(r.y) - 3
              const bw = Math.max(8, r.width * dr.scale + 6)
              const bh = Math.max(8, r.height * dr.scale + 6)
              g.save()
              g.globalAlpha = alpha
              g.fillStyle = 'rgba(77,107,254,0.10)'
              g.strokeStyle = 'rgba(77,107,254,0.88)'
              g.lineWidth = 2
              g.shadowColor = 'rgba(77,107,254,0.45)'
              g.shadowBlur = 12
              g.beginPath()
              if (typeof g.roundRect === 'function') g.roundRect(bx, by, bw, bh, 7)
              else g.rect(bx, by, bw, bh)
              g.fill()
              g.stroke()
              g.restore()
            }
          }

          // 3. Expanding Dual-Ring Click Ripples
          if (a.ripples.length > 0) {
            a.ripples = a.ripples.filter(rp => now - rp.createdAt < 720)
            for (const rp of a.ripples) {
              const p = (now - rp.createdAt) / 720
              const rx = toX(rp.x)
              const ry = toY(rp.y)
              const color = rp.button === 'right' ? '217,119,6' : '77,107,254'
              g.save()
              g.beginPath()
              g.arc(rx, ry, 8 + p * 34, 0, Math.PI * 2)
              g.strokeStyle = `rgba(${color},${(1 - p) * 0.72})`
              g.lineWidth = 2.4 * (1 - p * 0.5)
              g.stroke()
              if (p > 0.14) {
                const p2 = (p - 0.14) / 0.86
                g.beginPath()
                g.arc(rx, ry, 5 + p2 * 22, 0, Math.PI * 2)
                g.strokeStyle = `rgba(56,189,248,${(1 - p2) * 0.55})`
                g.lineWidth = 1.6
                g.stroke()
              }
              g.restore()
            }
          }

          // 4. Scroll Direction Hint
          if (a.scrollHint) {
            const p = (now - a.scrollHint.createdAt) / 600
            if (p >= 1) {
              a.scrollHint = null
            } else {
              const alpha = Math.sin(p * Math.PI)
              const dir = a.scrollHint.direction
              const cx = dr.x + dr.w * 0.5
              const cy = dr.y + dr.h * 0.5 + (dir === 'up' ? -p * 26 : p * 26)
              g.save()
              g.globalAlpha = alpha * 0.9
              g.fillStyle = 'rgba(15,23,42,0.72)'
              g.beginPath()
              if (typeof g.roundRect === 'function') g.roundRect(cx - 20, cy - 16, 40, 32, 16)
              else g.rect(cx - 20, cy - 16, 40, 32)
              g.fill()
              g.strokeStyle = '#fff'
              g.lineWidth = 2.2
              g.lineCap = 'round'
              g.lineJoin = 'round'
              g.beginPath()
              if (dir === 'up') {
                g.moveTo(cx - 6, cy + 3); g.lineTo(cx, cy - 4); g.lineTo(cx + 6, cy + 3)
              } else {
                g.moveTo(cx - 6, cy - 3); g.lineTo(cx, cy + 4); g.lineTo(cx + 6, cy - 3)
              }
              g.stroke()
              g.restore()
            }
          }

          // 5. Curved Bezier Virtual AI Cursor + Luminous Trail + Action Pill
          const cur = a.cursor
          const targetOp = cur.visible && !suppressed ? 1 : 0
          cur.opacity += (targetOp - cur.opacity) * 0.16
          if (cur.moveStart > 0) {
            const p = Math.min(1, (now - cur.moveStart) / cur.moveDur)
            const e = easeOutCubic(p)
            const u = 1 - e
            cur.x = u * u * cur.startX + 2 * u * e * cur.ctrlX + e * e * cur.targetX
            cur.y = u * u * cur.startY + 2 * u * e * cur.ctrlY + e * e * cur.targetY
            a.trail.push({ x: cur.x, y: cur.y, t: now })
            if (p >= 1) cur.moveStart = 0
          }
          a.trail = a.trail.filter(pt => now - pt.t < 260)

          if (a.trail.length > 1 && cur.opacity > 0.03) {
            g.save()
            for (let i = 1; i < a.trail.length; i++) {
              const p0 = a.trail[i - 1]
              const p1 = a.trail[i]
              const life = 1 - (now - p1.t) / 260
              g.beginPath()
              g.moveTo(toX(p0.x), toY(p0.y))
              g.lineTo(toX(p1.x), toY(p1.y))
              g.strokeStyle = `rgba(77,107,254,${life * 0.42 * cur.opacity})`
              g.lineWidth = Math.max(1, life * 4.5)
              g.lineCap = 'round'
              g.stroke()
            }
            g.restore()
          }

          if (cur.opacity > 0.02) {
            const px = toX(cur.x)
            const py = toY(cur.y)
            let pressScale = 1
            if (cur.bounce > 0) {
              const bp = (now - cur.bounce) / 220
              if (bp < 1) pressScale = 1 - Math.sin(bp * Math.PI) * 0.24
              else cur.bounce = 0
            }

            g.save()
            g.globalAlpha = cur.opacity
            g.translate(px, py)
            g.scale(pressScale, pressScale)
            g.shadowColor = 'rgba(15,23,42,0.38)'
            g.shadowBlur = 8
            g.shadowOffsetY = 2
            g.beginPath()
            g.moveTo(0, 0)
            g.lineTo(0, 18)
            g.lineTo(4.6, 13.8)
            g.lineTo(8.5, 21)
            g.lineTo(11.3, 19.6)
            g.lineTo(7.4, 12.6)
            g.lineTo(13.2, 12.2)
            g.closePath()
            g.fillStyle = '#4d6bfe'
            g.fill()
            g.lineWidth = 1.6
            g.strokeStyle = '#ffffff'
            g.stroke()
            g.restore()

            if (cur.label && now < cur.labelUntil) {
              g.save()
              g.globalAlpha = cur.opacity * Math.min(1, (cur.labelUntil - now) / 260)
              g.font = '500 11px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif'
              const textW = g.measureText(cur.label).width
              const pillW = textW + 14
              const pillH = 22
              const lx = Math.min(cw - pillW - 6, Math.max(6, px + 14))
              const ly = Math.min(ch - pillH - 6, Math.max(6, py + 18))
              g.fillStyle = 'rgba(15,23,42,0.82)'
              g.beginPath()
              if (typeof g.roundRect === 'function') g.roundRect(lx, ly, pillW, pillH, 11)
              else g.rect(lx, ly, pillW, pillH)
              g.fill()
              g.fillStyle = '#ffffff'
              g.fillText(cur.label, lx + 7, ly + 14.5)
              g.restore()
            }
          }
        }

        rafId = requestAnimationFrame(drawFrame)
        return () => cancelAnimationFrame(rafId)
      }, [visible])

      const screenToViewport = (clientX, clientY) => {
        const stage = stageRef.current
        if (!stage) return null
        const rect = stage.getBoundingClientRect()
        const dr = drawRectRef.current
        if (!dr.scale || !dr.w || !dr.h) return null
        const lx = clientX - rect.left - dr.x
        const ly = clientY - rect.top - dr.y
        if (lx < 0 || ly < 0 || lx > dr.w || ly > dr.h) return null
        return {
          x: Math.round(lx / dr.scale),
          y: Math.round(ly / dr.scale),
        }
      }

      const handleCanvasClick = (e) => {
        if (!state.running) return
        const pt = screenToViewport(e.clientX, e.clientY)
        if (!pt) return
        animRef.current.humanSuppressedUntil = performance.now() + 2600
        stageRef.current?.focus?.()
        void aiBrowserStore.sendInput({ kind: 'click', x: pt.x, y: pt.y, button: 'left' })
      }

      const handleCanvasWheel = (e) => {
        if (!state.running) return
        const pt = screenToViewport(e.clientX, e.clientY)
        if (!pt) return
        e.preventDefault()
        animRef.current.humanSuppressedUntil = performance.now() + 1800
        void aiBrowserStore.sendInput({ kind: 'wheel', x: pt.x, y: pt.y, deltaX: e.deltaX, deltaY: e.deltaY })
      }

      const handleCanvasKeyDown = (e) => {
        if (!state.running) return
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return
        e.preventDefault()
        animRef.current.humanSuppressedUntil = performance.now() + 1800
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          void aiBrowserStore.sendInput({ kind: 'text', text: e.key })
        } else {
          const mods = []
          if (e.ctrlKey) mods.push('Ctrl')
          if (e.metaKey) mods.push('Meta')
          if (e.altKey) mods.push('Alt')
          if (e.shiftKey && e.key.length > 1) mods.push('Shift')
          void aiBrowserStore.sendInput({ kind: 'key', key: [...mods, e.key].join('+') })
        }
      }

      const submitUrl = (e) => {
        e.preventDefault()
        const target = urlInput.trim()
        if (!target) return
        setEditingUrl(false)
        void aiBrowserStore.action('navigate', target)
      }

      const submitMobileText = (e) => {
        e.preventDefault()
        if (!mobileText) return
        void aiBrowserStore.sendInput({ kind: 'text', text: mobileText })
        setMobileText('')
      }

      const animsOn = state.config?.animationsEnabled !== false

      return h('div', { className: 'ca-ab-root', 'data-ai-browser-panel': '' },
        // Tab strip
        state.running && state.tabs.length > 0 ? h('div', { className: 'ca-ab-tabs' },
          state.tabs.map(tab => h('button', {
            key: tab.id,
            type: 'button',
            className: `ca-ab-tab ${tab.id === state.activeTabId ? 'ca-ab-tab-on' : ''}`,
            onClick: () => void aiBrowserStore.action('switchtab', '', tab.id),
            title: tab.url,
          },
            h('span', { className: 'ca-ab-tab-title' }, tab.loading ? '加载中…' : (tab.title || '新标签页')),
            h('span', {
              className: `ca-ab-tab-pin ${tab.pinned ? 'ca-ab-tab-pin-on' : ''}`,
              role: 'button',
              'aria-label': tab.pinned ? '取消固定标签页' : '固定标签页',
              title: tab.pinned ? '取消固定（仍可持久化恢复顺序）' : '固定（自动标签页淘汰时保留）',
              onClick: (e) => {
                e.stopPropagation()
                void aiBrowserStore.action(tab.pinned ? 'unpintab' : 'pintab', '', tab.id)
              },
            }, tab.pinned ? '★' : '☆'),
            state.tabs.length > 1 ? h('span', {
              className: 'ca-ab-tab-x',
              role: 'button',
              'aria-label': '关闭标签页',
              onClick: (e) => {
                e.stopPropagation()
                void aiBrowserStore.action('closetab', '', tab.id)
              },
            }, '×') : null,
          )),
          h('button', {
            type: 'button',
            className: 'ca-ab-tab-add',
            title: '新建标签页',
            onClick: () => void aiBrowserStore.action('newtab', ''),
          }, '+'),
        ) : null,

        // Compact navigation toolbar
        h('div', { className: 'ca-ab-bar' },
          h('button', {
            type: 'button',
            className: 'ca-ab-ico-btn',
            title: '后退',
            disabled: !state.running || !activeTab?.canGoBack,
            onClick: () => void aiBrowserStore.action('back'),
          }, '←'),
          h('button', {
            type: 'button',
            className: 'ca-ab-ico-btn',
            title: '前进',
            disabled: !state.running || !activeTab?.canGoForward,
            onClick: () => void aiBrowserStore.action('forward'),
          }, '→'),
          h('button', {
            type: 'button',
            className: 'ca-ab-ico-btn',
            title: '刷新',
            disabled: !state.running,
            onClick: () => void aiBrowserStore.action('reload'),
          }, '↻'),
          h('form', { className: 'ca-ab-url-form', onSubmit: submitUrl },
            h('input', {
              type: 'text',
              className: 'ca-ab-url-input',
              value: urlInput,
              placeholder: '输入网址（如 localhost:3000 或 example.com）',
              onFocus: () => setEditingUrl(true),
              onBlur: () => setEditingUrl(false),
              onChange: (e) => setUrlInput(e.target.value),
            }),
          ),
          h('button', {
            type: 'button',
            className: `ca-ab-ico-btn ${animsOn ? 'ca-ab-ico-on' : ''}`,
            title: animsOn ? '关闭虚拟鼠标动效' : '开启虚拟鼠标动效',
            onClick: () => void aiBrowserStore.updateConfig({ animationsEnabled: !animsOn }),
          }, '✨'),
          h('button', {
            type: 'button',
            className: `ca-ab-ico-btn ${showMobileKeys ? 'ca-ab-ico-on' : ''}`,
            title: '输入文本 / 快捷按键（手机接管专用）',
            onClick: () => setShowMobileKeys(v => !v),
          }, '⌨'),
          state.running ? h('button', {
            type: 'button',
            className: 'ca-ab-ico-btn ca-ab-stop-btn',
            title: '停止后台浏览器',
            onClick: () => void aiBrowserStore.action('stop'),
          }, '■') : null,
        ),

        // Persistent browser status strip (kept compact for mobile)
        h('div', { className: 'ca-ab-status-strip', 'data-ai-browser-panel-status': '' },
          h('strong', null, state.stateLabel || (state.running ? '运行中' : '未启动')),
          h('span', null, `标签 ${state.tabs?.length || 0}`),
          h('span', null, state.temporaryProfile ? '临时 Profile' : '持久 Profile'),
          h('span', null, Number(state.config?.idleTimeoutMinutes) === 0
            ? '永不回收'
            : `空闲 ${state.config?.idleTimeoutMinutes ?? 15} 分钟回收`),
          state.idleProtected ? h('span', null, '任务保护中') : null,
          state.taskLeaseCount ? h('span', null, `占用 ${state.taskLeaseCount}`) : null,
          state.downloadingCount ? h('span', null, `下载 ${state.downloadingCount}`) : null,
          state.pendingDialog ? h('span', { className: 'ca-ab-status-error' }, '原生对话框待处理') : null,
          state.humanWait ? h('span', { className: 'ca-ab-status-warn' }, 'AI 已暂停') : null,
          state.uptimeMs > 0 ? h('span', null, (() => {
            const minutes = Math.floor(state.uptimeMs / 60000)
            const hours = Math.floor(minutes / 60)
            return hours > 0 ? `${hours}h ${minutes % 60}m` : `${Math.max(1, minutes)}m`
          })()) : null,
        ),

        // Human takeover banner
        state.humanWait ? h('div', { className: 'ca-ab-human-banner' },
          h('div', { className: 'ca-ab-human-copy' },
            h('strong', null, 'AI 请求你接管操作'),
            h('span', null, state.humanWait.reason || '完成后请点击继续'),
          ),
          h('div', { className: 'ca-ab-human-actions' },
            h('button', {
              type: 'button',
              className: 'ca-ab-human-btn',
              onClick: () => void aiBrowserStore.resolveHuman('continued'),
            }, '已完成，继续'),
            h('button', {
              type: 'button',
              className: 'ca-ab-human-btn ca-ab-human-secondary',
              onClick: () => void aiBrowserStore.resolveHuman('cancelled'),
            }, '取消接管'),
            h('button', {
              type: 'button',
              className: 'ca-ab-human-btn ca-ab-human-danger',
              onClick: () => void aiBrowserStore.action('stop'),
            }, '停止任务'),
          ),
        ) : null,

        state.lastError ? h('div', { className: 'ca-err-bar ca-ab-err' }, state.lastError) : null,

        // Dual-canvas live viewport OR clean idle state
        h('div', {
          ref: stageRef,
          className: 'ca-ab-stage',
          tabIndex: 0,
          onWheel: handleCanvasWheel,
          onKeyDown: handleCanvasKeyDown,
          onPointerMove: (e) => {
            if (e.pointerType === 'mouse' && state.running) {
              animRef.current.humanSuppressedUntil = performance.now() + 900
            }
          },
        },
          state.running && state.frame
            ? h(React.Fragment, null,
                h('canvas', {
                  ref: screenCanvasRef,
                  className: 'ca-ab-canvas',
                  onClick: handleCanvasClick,
                  onContextMenu: (e) => {
                    e.preventDefault()
                    const pt = screenToViewport(e.clientX, e.clientY)
                    if (pt) void aiBrowserStore.sendInput({ kind: 'click', x: pt.x, y: pt.y, button: 'right' })
                  },
                }),
                h('canvas', {
                  ref: animCanvasRef,
                  className: 'ca-ab-anim-canvas',
                }),
              )
            : h('div', { className: 'ca-ab-empty' },
                h(BrowserSparkleIcon, { size: 32 }),
                h('div', { className: 'ca-ab-empty-title' },
                  !state.installed
                    ? '未检测到 Chrome / Chromium / Edge'
                    : (['starting', 'recovering', 'stopping'].includes(state.state) || state.restoring
                        ? (state.stateLabel || '正在恢复')
                        : '内置 AI 浏览器已就绪')),
                h('div', { className: 'ca-ab-empty-desc' },
                  state.installed
                    ? `复用本机 ${state.browserName || 'Chromium'} · 支持无桌面 Linux 与手机接管 · 虚拟鼠标 60 FPS 动画`
                    : (state.platform === 'linux'
                        ? '请在服务器安装：sudo apt install -y chromium，或在「插件 → dsh-agents-hub → 设置」指定路径。'
                        : '请安装 Chrome / Edge，或在「插件 → dsh-agents-hub → 设置」手动指定浏览器路径。')),
                state.installed ? h('button', {
                  type: 'button',
                  className: 'ca-ab-start-btn',
                  onClick: () => void aiBrowserStore.action('navigate', 'https://example.com'),
                }, '启动浏览器预览') : null,
              ),
        ),

        // Optional quick input / key bar (especially handy on mobile touchscreens!)
        showMobileKeys && state.running ? h('form', { className: 'ca-ab-keybar', onSubmit: submitMobileText },
          h('input', {
            type: 'text',
            className: 'ca-ab-url-input',
            value: mobileText,
            placeholder: '输入文字发送到当前网页输入框…',
            onChange: (e) => setMobileText(e.target.value),
          }),
          h('button', { type: 'submit', className: 'ca-ab-human-btn' }, '输入'),
          h('button', { type: 'button', className: 'ca-ab-ico-btn', onClick: () => void aiBrowserStore.sendInput({ kind: 'key', key: 'Enter' }) }, '↵'),
          h('button', { type: 'button', className: 'ca-ab-ico-btn', onClick: () => void aiBrowserStore.sendInput({ kind: 'key', key: 'Backspace' }) }, '⌫'),
          h('button', { type: 'button', className: 'ca-ab-ico-btn', onClick: () => void aiBrowserStore.sendInput({ kind: 'key', key: 'Escape' }) }, 'Esc'),
        ) : null,
      )
    }

    // ------------------------------------------------------------------------
    // Surface 7: Custom DSH-Native Tool Cards (`tool.call.toolview`)
    // ------------------------------------------------------------------------

    function safeParseJson(raw) {
      if (!raw || typeof raw !== 'string') return null
      try { return JSON.parse(raw) } catch { return null }
    }

    function openSubagentSidebar(ctx, childSessionId, parentSessionId) {
      if (!childSessionId) return
      const sidebarRight = ctx.get?.('sidebarRight')
      const uri = parentSessionId
        ? `dsh-resource://subagentchat/session/${encodeURIComponent(childSessionId)}?parent=${encodeURIComponent(parentSessionId)}&mode=continuable`
        : `dsh-resource://subagentchat/session/${encodeURIComponent(childSessionId)}`
      if (sidebarRight && typeof sidebarRight.openResource === 'function') {
        sidebarRight.openResource(uri, { kind: 'subagentchat', preferNewPane: true })
        return
      }
      const uiWs = ctx.get?.('uiWorkspace')
      if (uiWs && typeof uiWs.openSession === 'function') {
        uiWs.openSession(parentSessionId
          ? { parentSessionId, childSessionId, mode: 'continuable' }
          : childSessionId)
      }
    }

    function openSubagentMain(ctx, childSessionId, parentSessionId) {
      if (!childSessionId) return
      const uiWs = ctx.get?.('uiWorkspace')
      if (uiWs && typeof uiWs.openSession === 'function') {
        uiWs.openSession(parentSessionId
          ? { parentSessionId, childSessionId, mode: 'continuable' }
          : childSessionId)
      }
    }

    function extractToolResultText(block) {
      if (!block || !Array.isArray(block.content)) return ''
      return block.content
        .map(item => item && item.type === 'text' ? item.text : JSON.stringify(item))
        .join('\n')
        .trim()
    }

    function HubDelegateToolCard(props) {
      const { phase, block, sessionId, ctx, sessionsList } = props
      const [expanded, setExpanded] = React.useState(false)

      const settled = phase === 'result' && block && 'content' in block
      const argsRaw = settled ? block.call?.argsRaw : block?.argsRaw
      const args = React.useMemo(() => safeParseJson(argsRaw) || {}, [argsRaw])
      const resultText = React.useMemo(() => settled ? extractToolResultText(block) : '', [settled, block])
      const resultObj = React.useMemo(() => safeParseJson(resultText), [resultText])

      const targetKey = String(resultObj?.agent || args.agent || 'native').toLowerCase()
      const runtimeKey = AGENTS[targetKey] ? targetKey : (targetKey === 'dsh' ? 'native' : 'native')
      const agentInfo = AGENTS[runtimeKey] || AGENTS.native
      const taskSummary = String(args.task || '').replace(/\s+/g, ' ').trim()
      const workerName = resultObj?.name || args.name || resultObj?.workerId || ''

      // Discover live child session even mid-flight while `hub_delegate` is still running!
      const liveCatalogChild = React.useSyncExternalStore(
        React.useCallback(fn => sessionsList ? sessionsList.subscribe(fn) : () => {}, [sessionsList]),
        React.useCallback(() => {
          if (resultObj?.childSessionId) return resultObj.childSessionId
          if (!sessionsList || !sessionId) return null
          const snap = sessionsList.getSnapshot()
          const cat = snap?.projectionsBySession?.[sessionId]?.values?.subagentCatalog
          if (!Array.isArray(cat) || cat.length === 0) return null
          const prefix = agentInfo.name
          for (let i = cat.length - 1; i >= 0; i -= 1) {
            const entry = cat[i]
            if (!entry || entry.mode === 'external') continue
            if (args.name && entry.name === args.name) return entry.id
            if (typeof entry.label === 'string' && entry.label.startsWith(prefix)) return entry.id
          }
          return null
        }, [sessionsList, sessionId, resultObj, args.name, agentInfo.name]),
      )

      const childSessionId = resultObj?.childSessionId || liveCatalogChild
      const parentSessionId = resultObj?.parentSessionId || sessionId

      const isError = settled && (block.isError || resultObj?.status === 'error')
      const isRunning = phase !== 'result' || resultObj?.status === 'running'
      const statusLabel = isError
        ? '执行失败'
        : (resultObj?.status === 'running'
            ? '并行运行中'
            : (phase !== 'result' ? '执行中…' : '已完成'))

      const costUsd = typeof resultObj?.usage?.estimatedUsd === 'number' && resultObj.usage.estimatedUsd > 0
        ? formatUsd(resultObj.usage.estimatedUsd)
        : null
      const delivCount = Array.isArray(resultObj?.deliverables) ? resultObj.deliverables.length : 0
      const branch = resultObj?.worktree?.branch || resultObj?.branch || null
      const modelLabel = resultObj?.model && resultObj.model !== 'default'
        ? resultObj.model
        : (args.model && args.model !== 'default' ? args.model : null)

      const hasBody = Boolean(resultObj?.output || resultText || taskSummary)

      return h('div', { className: 'ca-tool-card', 'data-tool': 'hub_delegate' },
        h('div', {
          className: 'ca-tool-head',
          onClick: () => { if (hasBody) setExpanded(v => !v) },
        },
          h('span', { className: 'ca-tool-ico' }, h(AgentIcon, { runtime: runtimeKey, size: 14 })),
          h('span', { className: 'ca-tool-title' },
            workerName ? `委派 ${agentInfo.name} · ${workerName}` : `委派 ${agentInfo.name}`),
          modelLabel ? h('span', { className: 'ca-tool-chip' }, modelLabel) : null,
          branch ? h('span', { className: 'ca-tool-chip' }, branch) : null,
          taskSummary
            ? h('span', { className: 'ca-tool-summary', title: taskSummary }, taskSummary)
            : null,
          h('div', { className: 'ca-tool-right', onClick: e => e.stopPropagation() },
            delivCount > 0 ? h('span', { className: 'ca-tool-meta' }, `${delivCount} 产物`) : null,
            costUsd ? h('span', { className: 'ca-tool-meta' }, costUsd) : null,
            h('span', {
              className: `ca-tool-status ${isError ? 'ca-tool-status-err' : (isRunning ? 'ca-tool-status-run' : 'ca-tool-status-ok')}`,
            },
              isRunning ? h('span', { className: 'ca-busy-dot' }) : null,
              statusLabel,
            ),
            childSessionId
              ? h('button', {
                  type: 'button',
                  className: 'ca-tool-open-btn',
                  title: '在右侧分栏实时查看子智能体对话并可插话',
                  onClick: () => openSubagentSidebar(ctx, childSessionId, parentSessionId),
                }, '侧栏查看')
              : null,
            childSessionId
              ? h('button', {
                  type: 'button',
                  className: 'ca-tool-open-btn ca-tool-open-subtle',
                  title: '切换到该子智能体会话',
                  onClick: () => openSubagentMain(ctx, childSessionId, parentSessionId),
                }, '进入')
              : null,
            hasBody
              ? h('button', {
                  type: 'button',
                  className: 'ca-tool-chev-btn',
                  'aria-label': expanded ? '收起详情' : '展开详情',
                  onClick: () => setExpanded(v => !v),
                }, h(ChevronIcon, { open: expanded }))
              : null,
          ),
        ),
        expanded && hasBody
          ? h('div', { className: 'ca-tool-body' },
              taskSummary
                ? h('div', { className: 'ca-tool-section' },
                    h('div', { className: 'ca-tool-sec-label' }, '任务指令'),
                    h('div', { className: 'ca-tool-pre' }, args.task || taskSummary),
                  )
                : null,
              resultObj?.output
                ? h('div', { className: 'ca-tool-section' },
                    h('div', { className: 'ca-tool-sec-label' }, '执行结果'),
                    h('div', { className: 'ca-tool-pre' }, resultObj.output),
                  )
                : (resultText
                    ? h('div', { className: 'ca-tool-section' },
                        h('div', { className: 'ca-tool-sec-label' }, '返回详情'),
                        h('div', { className: 'ca-tool-pre' }, resultText),
                      )
                    : null),
              resultObj?.worktree?.changedFiles?.length > 0
                ? h('div', { className: 'ca-tool-section' },
                    h('div', { className: 'ca-tool-sec-label' }, `Worktree 变更（${resultObj.worktree.branch || ''}）`),
                    h('div', { className: 'ca-tool-pre' }, resultObj.worktree.changedFiles.join('\n')),
                  )
                : null,
            )
          : null,
      )
    }

    const COMPACT_HUB_TOOL_LABELS = {
      codex_file_change: '文件变更',
      codex_image_gen: '生成图片',
      codex_collab: 'Codex 协作',
      hub_list_agents: '查看可用 Agent 与额度',
      hub_wait: '等待子智能体完成',
      hub_message: '实时插话 / 联系子智能体',
      dsh_list_tools: '发现 DSH 插件与 MCP 工具',
      dsh_call_tool: '调用 DSH 插件/MCP 工具',
      hub_team_tasks: '协作共享任务板',
      browser_open: 'AI 浏览器 · 打开网页',
      browser_snapshot: 'AI 浏览器 · 扫描页面',
      browser_click: 'AI 浏览器 · 点击元素',
      browser_type: 'AI 浏览器 · 输入文本',
      browser_press: 'AI 浏览器 · 按键',
      browser_scroll: 'AI 浏览器 · 滚动页面',
      browser_screenshot: 'AI 浏览器 · 截图',
      browser_tabs: 'AI 浏览器 · 标签页',
      browser_inspect: 'AI 浏览器 · 诊断调试',
      browser_wait_for_human: 'AI 浏览器 · 请求人工接管',
      browser_wait: 'AI 浏览器 · 等待页面状态',
      browser_hover: 'AI 浏览器 · 悬停',
      browser_select: 'AI 浏览器 · 选择下拉选项',
      browser_check: 'AI 浏览器 · 勾选 / 取消勾选',
      browser_drag: 'AI 浏览器 · 拖拽',
      browser_navigate: 'AI 浏览器 · 导航 / 前进后退',
      browser_dialog: 'AI 浏览器 · 处理原生对话框',
      browser_upload: 'AI 浏览器 · 上传文件',
      browser_download: 'AI 浏览器 · 下载管理',
      browser_task: 'AI 浏览器 · 长任务保护',
    }

    function HubCompactToolCard(props) {
      const { phase, block, toolName, sessionId, ctx } = props
      const [expanded, setExpanded] = React.useState(false)

      const settled = phase === 'result' && block && 'content' in block
      const argsRaw = settled ? block.call?.argsRaw : block?.argsRaw
      const args = React.useMemo(() => safeParseJson(argsRaw) || {}, [argsRaw])
      const resultText = React.useMemo(() => settled ? extractToolResultText(block) : '', [settled, block])
      const resultObj = React.useMemo(() => safeParseJson(resultText), [resultText])

      const title = COMPACT_HUB_TOOL_LABELS[toolName] || toolName
      const isError = settled && Boolean(block.isError)
      const isRunning = phase !== 'result'

      let subtitle = ''
      if (toolName === 'dsh_call_tool' && args.name) subtitle = String(args.name)
      else if (toolName === 'codex_file_change' && Array.isArray(args.changes)) {
        const files = args.changes.map(c => c?.path).filter(Boolean)
        subtitle = files.length > 1 ? `${files[0]} 等 ${files.length} 个文件` : files[0] || ''
      }
      else if (toolName === 'codex_collab') subtitle = [args.tool, args.model].filter(Boolean).join(' · ')
      else if (toolName === 'codex_image_gen') subtitle = String(args.prompt || args.revisedPrompt || '').slice(0, 96)
      else if (toolName === 'dsh_list_tools') subtitle = resultObj ? `${resultObj.totalTools ?? resultObj.tools?.length ?? 0} 个可用工具` : (args.query || '')
      else if (toolName === 'hub_wait' && resultObj) subtitle = `已完成 ${resultObj.completed?.length ?? 0} 个${resultObj.stillRunning?.length ? ` · 运行中 ${resultObj.stillRunning.length}` : ''}`
      else if (toolName === 'hub_message') subtitle = `${args.workerId || ''}${args.interrupt ? '（已中断）' : ''}`
      else if (toolName === 'hub_team_tasks') subtitle = `${args.action || 'list'}${args.subject ? ` · ${args.subject}` : ''}`
      else if (toolName === 'hub_list_agents' && resultObj?.agents) subtitle = `${resultObj.agents.length} 个 Agent`
      else if (toolName === 'browser_open') subtitle = resultObj?.url || (args.url ? String(args.url).split(/[?#]/)[0] : '')
      else if (toolName === 'browser_click') subtitle = args.ref ? `ref ${args.ref}` : (args.x !== undefined ? `(${args.x}, ${args.y})` : '')
      else if (toolName === 'browser_type') subtitle = args.ref ? `ref ${args.ref} · 输入内容已隐藏` : '输入内容已隐藏'
      else if (toolName === 'browser_wait_for_human') subtitle = args.reason || '等待用户接管'
      else if (toolName === 'browser_screenshot') subtitle = args.annotate ? '带元素框标注' : (resultObj?.width ? `${resultObj.width}×${resultObj.height}` : '')
      else if (toolName === 'browser_wait') subtitle = `${args.condition || 'element'}${args.state ? ` · ${args.state}` : ''}${args.timeoutSec !== undefined ? ` · ${args.timeoutSec}s` : ''}`
      else if (toolName === 'browser_hover') subtitle = args.ref ? `ref ${args.ref}` : '坐标悬停'
      else if (toolName === 'browser_select') subtitle = args.ref ? `ref ${args.ref}` : ''
      else if (toolName === 'browser_check') subtitle = args.ref ? `ref ${args.ref}${args.checked === undefined ? ' · 切换' : args.checked ? ' · 选中' : ' · 取消'}` : ''
      else if (toolName === 'browser_drag') subtitle = args.fromRef && args.toRef ? `${args.fromRef} → ${args.toRef}` : ''
      else if (toolName === 'browser_navigate') subtitle = args.action || 'reload'
      else if (toolName === 'browser_dialog') subtitle = args.action || 'status'
      else if (toolName === 'browser_upload') subtitle = `${Array.isArray(args.paths) ? args.paths.length : 0} 个文件`
      else if (toolName === 'browser_download') subtitle = `${args.action || 'list'}${resultObj?.download?.state ? ` · ${resultObj.download.state}` : ''}`
      else if (toolName === 'browser_task') subtitle = args.action || 'list'
      const isBrowserTool = AI_BROWSER_TOOLS.includes(toolName)

      const childLink = resultObj?.childSessionId
        ? { childId: resultObj.childSessionId, parentId: resultObj.parentSessionId || sessionId }
        : (Array.isArray(resultObj?.completed) && resultObj.completed.length === 1 && resultObj.completed[0]?.childSessionId
            ? { childId: resultObj.completed[0].childSessionId, parentId: resultObj.completed[0].parentSessionId || sessionId }
            : null)

      return h('div', { className: 'ca-tool-card', 'data-tool': toolName },
        h('div', {
          className: 'ca-tool-head',
          onClick: () => { if (resultText) setExpanded(v => !v) },
        },
          h('span', { className: 'ca-tool-ico' }, isBrowserTool ? h(BrowserSparkleIcon, { size: 13 }) : h(AgentIcon, { runtime: toolName.startsWith('codex_') ? 'codex' : 'native', size: 13 })),
          h('span', { className: 'ca-tool-title' }, title),
          subtitle ? h('span', { className: 'ca-tool-summary' }, subtitle) : null,
          h('div', { className: 'ca-tool-right', onClick: e => e.stopPropagation() },
            h('span', {
              className: `ca-tool-status ${isError ? 'ca-tool-status-err' : (isRunning ? 'ca-tool-status-run' : 'ca-tool-status-ok')}`,
            },
              isRunning ? h('span', { className: 'ca-busy-dot' }) : null,
              isError ? '失败' : (isRunning ? '执行中…' : '完成'),
            ),
            isBrowserTool
              ? h('button', {
                  type: 'button',
                  className: 'ca-tool-open-btn',
                  onClick: () => {
                    try { ctx.get?.('sidebarRight')?.openTab?.(AI_BROWSER_KIND) } catch { /* ignore */ }
                  },
                }, '侧栏查看')
              : null,
            childLink
              ? h('button', {
                  type: 'button',
                  className: 'ca-tool-open-btn',
                  onClick: () => openSubagentSidebar(ctx, childLink.childId, childLink.parentId),
                }, '侧栏查看')
              : null,
            resultText
              ? h('button', {
                  type: 'button',
                  className: 'ca-tool-chev-btn',
                  onClick: () => setExpanded(v => !v),
                }, h(ChevronIcon, { open: expanded }))
              : null,
          ),
        ),
        expanded && resultText
          ? h('div', { className: 'ca-tool-body' },
              h('div', { className: 'ca-tool-pre' }, resultText.slice(0, 6000)),
            )
          : null,
      )
    }

    // ------------------------------------------------------------------------
    // Surface 5: Sidebar Session Row Brand Icon (`sidebar.session.row.leading`)
    // ------------------------------------------------------------------------

    function SidebarSessionAgentIcon({ sessionId, sessionsList }) {
      const runtime = React.useSyncExternalStore(
        React.useCallback(fn => sessionsList.subscribe(fn), [sessionsList]),
        React.useCallback(() => {
          const summary = sessionsList.getSnapshot()?.byId?.[sessionId]
          const proj = summary?.projectionValues
          const fromBinding = proj?.[BINDING_PROJECTION_KEY]?.activeRuntime
          if (typeof fromBinding === 'string' && AGENTS[fromBinding]) return fromBinding
          return runtimeFromModelProjection(proj?.[MODEL_PROJECTION_KEY])
        }, [sessionsList, sessionId]),
      )

      if (!runtime) return null
      return h('span', {
        className: 'ca-row-brand',
        title: AGENTS[runtime]?.name || runtime,
      }, h(AgentIcon, { runtime, size: 13 }))
    }

    // ------------------------------------------------------------------------
    // Styles (100% aligned with DSH native MenuSurface & Settings cards)
    // ------------------------------------------------------------------------

    const CSS = `
.ca-icon{display:inline-block;vertical-align:middle}
.ca-ico-img{display:inline-block;vertical-align:middle;user-select:none;-webkit-user-drag:none}
.ca-qoder-ico-wrap{display:inline-flex;align-items:center;justify-content:center;flex:none}
.ca-ico-dark{display:none}
@media (prefers-color-scheme: dark){.ca-ico-light{display:none}.ca-ico-dark{display:inline-block}}
[data-theme='dark'] .ca-ico-light,.dark .ca-ico-light{display:none}
[data-theme='dark'] .ca-ico-dark,.dark .ca-ico-dark{display:inline-block}
.ca-credit-chip{flex:none;padding:1px 6px;border-radius:5px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.09));color:var(--dsw-alias-label-secondary);font-size:10.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
.ca-credit-free{background:rgba(22,163,74,.12);color:var(--dsw-alias-state-success-primary,#16a34a);font-weight:500}
.ca-chevron{flex:none;color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary));transition:transform .12s ease}
.ca-chevron-open{transform:rotate(180deg)}
@keyframes ca-spin-anim{to{transform:rotate(360deg)}}
.ca-spin{animation:ca-spin-anim .8s linear infinite}
@keyframes ca-pulse{0%,100%{opacity:.35;transform:scale(.85)}50%{opacity:1;transform:scale(1.1)}}
.ca-busy-dot{width:6px;height:6px;border-radius:999px;background:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary));animation:ca-pulse 1s ease-in-out infinite;flex:none}

/* Orca-style Primary Agent Switcher (Hero + Session Header) */
.ca-agent-anchor{display:inline-flex;align-items:center;flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden}
.ca-hero-agent-btn{display:inline-flex;align-items:center;gap:6px;height:28px;min-width:0;max-width:100%;overflow:hidden;padding:0 6px 0 8px;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13.5px;line-height:20px;font-weight:400;white-space:nowrap;cursor:pointer;transition:background .12s ease}
.ca-hero-agent-btn:hover:not(:disabled),.ca-hero-agent-open{background:var(--dsw-alias-interactive-bg-hover)}
.ca-hero-agent-btn:disabled{opacity:.55;cursor:default}
.ca-agent-btn-label{min-width:0;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.ca-header-badge{display:inline-flex;align-items:center;gap:5px;height:26px;min-width:0;max-width:100%;overflow:hidden;padding:0 7px 0 8px;border:none;border-radius:var(--dsw-radius-sm,7px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;font-weight:400;white-space:nowrap;cursor:pointer;transition:background .12s ease,color .12s ease}
.ca-header-badge:hover:not(:disabled),.ca-header-badge-open{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}

.ca-agent-menu{position:fixed;z-index:1200;box-sizing:border-box;display:flex;flex-direction:column;overflow-y:auto;overscroll-behavior:contain;padding:5px;border:none;border-radius:var(--dsw-radius-lg,14px);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-layer-1,#fff));backdrop-filter:var(--dsw-menu-backdrop-filter,none);color:var(--dsw-alias-label-primary);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent,0 8px 28px rgba(0,0,0,.12),0 0 0 1px var(--dsw-alias-border-l1));font-family:inherit;font-size:13px}
.ca-menu-sec-label{padding:5px 8px 3px;color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:500}
.ca-menu-sec-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ca-menu-sec-meta{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.ca-menu-divider{height:1px;margin:4px 6px;background:var(--dsw-alias-border-l1)}
.ca-agent-opt{display:flex;align-items:center;gap:9px;width:100%;padding:7px 8px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;transition:background .1s ease}
.ca-agent-opt:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.ca-agent-opt:disabled{opacity:.5;cursor:default}
.ca-agent-opt-copy{display:flex;flex-direction:column;min-width:0;flex:1;gap:1px}
.ca-agent-opt-head{display:flex;align-items:center;gap:6px;min-width:0}
.ca-agent-opt-name{font-size:13px;line-height:18px;font-weight:400;white-space:nowrap}
.ca-agent-opt-sel .ca-agent-opt-name{font-weight:500}
.ca-agent-opt-desc{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ca-agent-opt-quota{display:inline-flex;align-items:center;gap:4px;margin-left:auto;padding:1px 6px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.08));color:var(--dsw-alias-label-secondary);font-size:10.5px;font-variant-numeric:tabular-nums;white-space:nowrap}
.ca-agent-opt-quota::before{content:'';width:5px;height:5px;border-radius:999px;flex:none}
.ca-qtag-ok::before{background:var(--dsw-alias-state-success-primary,#16a34a)}
.ca-qtag-warn::before{background:var(--dsw-alias-state-warn-primary,#d97706)}
.ca-qtag-danger::before{background:var(--dsw-alias-state-error-primary,#dc2626)}
.ca-qtag-neutral::before{background:var(--dsw-alias-state-idle-primary,#9ca3af)}

/* Focused Model Trigger & Popover */
.ca-picker-root{display:inline-flex;align-items:center;min-width:0;max-width:100%}
.ca-trigger{display:inline-flex;align-items:center;gap:5px;height:28px;max-width:300px;padding:0 6px 0 8px;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:400;white-space:nowrap;cursor:pointer;transition:background .12s ease,color .12s ease}
.ca-trigger:hover:not(:disabled),.ca-trigger-open{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ca-trigger:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}
.ca-trigger:focus-visible{outline:none;box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
.ca-trigger-icon-wrap{display:inline-flex;align-items:center;justify-content:center;flex:none}
.ca-trigger-model{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-weight:400}
.ca-trigger-effort{flex:none;color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary));font-size:12px;font-weight:400}
.ca-trigger-effort::before{content:'·';margin-right:4px;opacity:.7}
.ca-trigger-team-icon{display:inline-flex;align-items:center;justify-content:center;flex:none;line-height:0}
.ca-trigger-team:not(:disabled) .ca-trigger-team-icon,.ca-trigger-team:not(:disabled) .ca-trigger-effort,.ca-trigger-team:not(:disabled) .ca-chevron{color:var(--dsw-alias-button-info-fill,#2563eb)}
.ca-trigger-team .ca-trigger-effort::before{content:none}

.ca-picker-panel{position:fixed;z-index:1200;box-sizing:border-box;display:flex;flex-direction:column;border:none;border-radius:var(--dsw-radius-lg,14px);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-layer-1,#fff));backdrop-filter:var(--dsw-menu-backdrop-filter,none);color:var(--dsw-alias-label-primary);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent,0 8px 28px rgba(0,0,0,.12),0 0 0 1px var(--dsw-alias-border-l1));overflow:hidden;font-family:inherit;font-size:13px}
.ca-source{display:flex;gap:2px;margin:3px 9px 5px;padding:3px;border-radius:10px;background:var(--dsw-alias-bg-module-platform,rgba(127,127,127,.11));flex:none}
.ca-source button{flex:1;font:inherit;font-weight:500;font-size:12px;border:none;border-radius:7px;cursor:pointer;background:none;color:var(--dsw-alias-label-secondary);padding:5px 4px;min-height:28px}
.ca-source button:hover{color:var(--dsw-alias-label-primary)}
.ca-source button[aria-pressed=true]{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 1px 3px rgba(0,0,0,.1)}
.ca-provider-filter{display:grid;grid-template-columns:max-content minmax(0,1fr);align-items:center;gap:10px;flex:none;font-size:12px;color:var(--dsw-alias-label-secondary);padding:3px 12px 6px}
.ca-bottom-sheet .ca-source button{min-height:36px}
.ca-dock-pill.ca-source-pill{cursor:default}
.ca-picker-panel:has(.ca-source){overflow-y:auto}
.ca-picker-panel:has(.ca-source) .ca-model-list{min-height:80px}
.ca-picker-head{display:flex;align-items:center;gap:6px;padding:9px 12px 6px;flex:none}
.ca-picker-head-title{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.ca-picker-head-count{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}

.ca-search-wrap{display:flex;align-items:center;gap:6px;margin:0 8px 2px;padding:5px 6px 7px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
.ca-search-ico{flex:none;color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary))}
.ca-search-input{flex:1;min-width:0;border:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;outline:none}
.ca-search-input::placeholder{color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary))}
.ca-search-clear{border:none;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:15px;line-height:1;padding:0 4px;border-radius:999px}
.ca-search-clear:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}

.ca-model-list{flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:4px 6px 6px;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
.ca-group{display:flex;flex-direction:column;gap:1px;margin-bottom:4px}
.ca-group:last-child{margin-bottom:0}
.ca-group-head{display:flex;align-items:center;gap:6px;padding:5px 8px 3px;color:var(--dsw-alias-label-tertiary);font-size:11px;font-weight:500}
.ca-group-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ca-group-count{color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary));font-variant-numeric:tabular-nums}

.ca-model-row{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:6px 9px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;transition:background .1s ease}
.ca-model-row:hover,.ca-model-row-hl{background:var(--dsw-alias-interactive-bg-hover)}
.ca-row-copy{display:flex;flex-direction:column;min-width:0;flex:1;gap:1px}
.ca-row-title{font-size:13px;line-height:18px;font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ca-model-row-selected .ca-row-title{font-weight:500}
.ca-row-sub{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ca-row-check{flex:none;color:var(--dsw-alias-label-primary);display:inline-flex}

/* Inline Reasoning Effort Bar (clean left-aligned track, no awkward right dangle) */
.ca-effort-bar{display:flex;flex-direction:column;gap:6px;padding:8px 10px 10px;border-top:1px solid var(--dsw-alias-border-l1);background:transparent;flex:none}
.ca-effort-label{font-size:11.5px;font-weight:500;color:var(--dsw-alias-label-tertiary);padding-left:2px}
.ca-effort-pills{display:flex;flex-wrap:wrap;gap:3px;padding:2px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.08))}
.ca-effort-pill{height:24px;padding:0 8px;border:none;border-radius:calc(var(--dsw-radius-sm,8px) - 2px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;font-weight:400;cursor:pointer;transition:background .1s ease,color .1s ease,box-shadow .1s ease}
.ca-effort-pill:hover{color:var(--dsw-alias-label-primary)}
.ca-effort-pill-on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,.06),0 0 0 0.5px var(--dsw-alias-border-l1)}
.ca-team-bar{gap:4px}
.ca-team-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.ca-team-title-wrap{display:inline-flex;align-items:center;gap:6px;min-width:0}
.ca-team-title-icon{display:inline-flex;align-items:center;justify-content:center;flex:none;line-height:0;color:var(--dsw-alias-label-secondary)}
.ca-team-title-icon-on{color:var(--dsw-alias-button-info-fill,#2563eb)}
.ca-team-title{font-size:12.5px;font-weight:500;color:var(--dsw-alias-label-primary)}
.ca-team-desc{font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary)}
.ca-executor-desc{padding:0 12px 8px}
.ca-picker-panel:has(.ca-advisor-select){overflow-y:auto}
.ca-picker-panel:has(.ca-advisor-select) .ca-model-list{min-height:88px}

/* Current-Agent Single-Card Quota / Balance Pill & Popover */
.ca-dock-anchor{display:inline-flex;min-width:0;max-width:100%;overflow:hidden;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:20px}
.ca-dock-pill{display:inline-flex;box-sizing:border-box;align-items:center;gap:6px;min-width:0;max-width:100%;overflow:hidden;padding:2px 8px;border:none;border-radius:var(--dsw-radius-sm,7px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer;transition:background .12s ease,color .12s ease}
.ca-dock-pill:hover,.ca-dock-pill[aria-expanded='true']{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ca-dock-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:400}
.ca-dock-pill:hover .ca-dock-text,.ca-dock-pill[aria-expanded='true'] .ca-dock-text{color:var(--dsw-alias-label-primary)}
.ca-mini-bar{width:26px;height:3.5px;border-radius:999px;background:var(--dsw-alias-border-l2,rgba(128,128,128,.2));overflow:hidden;display:inline-flex}
.ca-mini-fill{height:100%;border-radius:999px}

.ca-quota-panel{position:fixed;z-index:1200;box-sizing:border-box;display:flex;flex-direction:column;overflow-y:auto;overscroll-behavior:contain;padding:12px 14px;border:none;border-radius:var(--dsw-radius-lg,14px);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-layer-1,#fff));backdrop-filter:var(--dsw-menu-backdrop-filter,none);color:var(--dsw-alias-label-primary);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent,0 8px 28px rgba(0,0,0,.12),0 0 0 1px var(--dsw-alias-border-l1));font-family:inherit;font-size:12px}
.ca-quota-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
.ca-quota-head-left{display:flex;align-items:center;gap:6px;min-width:0}
.ca-quota-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap}
.ca-quota-age{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.ca-refresh-btn{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 7px;border:none;border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;cursor:pointer;transition:background .12s ease,color .12s ease}
.ca-refresh-btn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.ca-refresh-btn:disabled{opacity:.5;cursor:default}

.ca-single-quota-body,.ca-dsh-bal-body{display:flex;flex-direction:column;gap:8px}
.ca-bal-row{display:flex;align-items:baseline;justify-content:space-between;gap:12px;font-size:12.5px}
.ca-bal-label{color:var(--dsw-alias-label-secondary)}
.ca-bal-val{font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.ca-quota-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l1)}
.ca-quota-foot-hint{font-size:11px;color:var(--dsw-alias-label-tertiary)}

/* User-message history and steering */
.ca-rewind-btn{display:inline-grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;color:var(--dsw-alias-label-secondary);background:none;cursor:pointer}
.ca-rewind-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ca-rewind-btn:disabled{opacity:.45;cursor:default}
.ca-steer-notice{padding:5px 10px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.45}
/* Shared Quota Progress Bars */
.ca-qcard-badges{display:flex;align-items:center;gap:5px;flex:none}
.ca-qcard-plan{padding:1px 7px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:500}
.ca-qcard-bars{display:flex;flex-direction:column;gap:9px}
.ca-qbar-item{display:flex;flex-direction:column;gap:4px}
.ca-qbar-meta{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:12px}
.ca-qbar-label{color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ca-qbar-right{display:flex;align-items:baseline;gap:6px;font-variant-numeric:tabular-nums;flex:none}
.ca-qbar-reset{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.ca-qbar-pct{font-weight:500;color:var(--dsw-alias-label-primary)}
.ca-qbar-pct-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,#d97706))}
.ca-qbar-pct-danger{color:var(--dsw-alias-state-error-primary,#dc2626)}
.ca-qbar-track{height:4px;border-radius:999px;background:var(--dsw-alias-border-l2,rgba(128,128,128,.18));overflow:hidden}
.ca-qbar-fill{height:100%;border-radius:999px;transition:width .25s ease}
.ca-qbar-fill-ok{background:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,#4d6bfe))}
.ca-qbar-fill-warn{background:var(--dsw-alias-state-warn-primary,#d97706)}
.ca-qbar-fill-danger{background:var(--dsw-alias-state-error-primary,#dc2626)}
.ca-qcard-note{font-size:12px;color:var(--dsw-alias-label-tertiary);line-height:1.5}
.ca-credit-summary{display:flex;flex-direction:column;gap:3px;padding:8px 10px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.06))}
.ca-credit-detail{font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.ca-qcard-empty-wrap{display:flex;flex-direction:column;gap:8px}
.ca-qcard-links{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:2px}
.ca-qcard-ext-link{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1));border-radius:var(--dsw-radius-sm,7px);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary);font-size:11.5px;font-weight:500;text-decoration:none;transition:background .12s ease}
.ca-qcard-ext-link:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ca-qcard-ext-subtle{color:var(--dsw-alias-label-secondary);font-weight:400}

/* Settings Page — Stacked Full-Width Native DSH Cards (matches 账号与余额) */
.ca-set-page{display:flex;flex-direction:column;gap:14px;container:ca-settings / inline-size;box-sizing:border-box;width:100%;min-width:0;padding:2px 0 24px;color:var(--dsw-alias-label-primary)}
.ca-set-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:0 2px}
.ca-set-head-copy{display:flex;flex-direction:column;gap:3px;min-width:0}
.ca-set-title{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary)}
.ca-set-sub{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.ca-set-refresh{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1));border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer;transition:background .12s ease}
.ca-set-refresh:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.ca-set-refresh:disabled{opacity:.5;cursor:default}

.ca-set-card{display:flex;flex-direction:column;gap:12px;padding:16px 18px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1,transparent)}
.ca-set-card-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}
.ca-set-card-id{display:flex;align-items:center;gap:8px;min-width:0}
.ca-set-card-name{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)}
.ca-set-bal-hero{font-size:18px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.ca-set-bal-rows{display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px solid var(--dsw-alias-border-l1)}
.ca-set-head-actions{display:flex;align-items:center;gap:6px;flex:none}
.ca-set-danger-btn{height:24px;padding:0 8px;border:none;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(220,38,38,.1));color:var(--dsw-alias-state-error-primary,#dc2626);font:inherit;font-size:11.5px;font-weight:500;cursor:pointer}

/* KPI Grid & Per-Agent Usage Breakdown */
.ca-kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
@media (max-width: 600px){.ca-kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.ca-kpi{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.05))}
.ca-kpi-label{font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.ca-kpi-val{font-size:16px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}

.ca-set-sublist{display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l1)}
.ca-agent-usage-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.ca-agent-usage-row:last-child{border-bottom:none;padding-bottom:0}
.ca-agent-usage-left{display:flex;align-items:center;gap:9px;min-width:0}
.ca-agent-usage-copy{display:flex;flex-direction:column;gap:1px;min-width:0}
.ca-agent-usage-name{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary)}
.ca-agent-usage-meta{font-size:11.5px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.ca-agent-usage-right{display:flex;flex-direction:column;align-items:flex-end;gap:1px;flex:none;font-variant-numeric:tabular-nums}
.ca-agent-usage-usd{font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary)}
.ca-agent-usage-tok{font-size:11px;color:var(--dsw-alias-label-tertiary)}

/* Per-Session Cost Card Popover */
.ca-cost-hero{font-size:14px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.ca-cost-rows{display:flex;flex-direction:column;gap:6px}
.ca-cost-routes{display:flex;flex-direction:column;gap:6px;margin-top:10px;padding-top:9px;border-top:1px solid var(--dsw-alias-border-l1)}
.ca-cost-sec-title{font-size:11px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.ca-cost-route{display:flex;flex-direction:column;gap:2px;padding:4px 0}
.ca-cost-route-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ca-cost-route-name{display:flex;align-items:center;gap:5px;min-width:0}
.ca-cost-route-model{font-size:12px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ca-cost-route-usd{font-size:12px;font-weight:500;font-variant-numeric:tabular-nums;flex:none}
.ca-cost-route-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}

/* Sidebar Row Brand Icon */
.ca-row-brand{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px}

/* Subagent Panel Brand Status Icon */
.ca-sub-status-brand{position:relative;display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px}
.ca-sub-live-dot{position:absolute;right:-1px;bottom:-1px;width:5px;height:5px;border-radius:999px;background:var(--dsw-alias-state-business-primary,#4d6bfe);box-shadow:0 0 0 1.5px var(--dsw-alias-bg-layer-1,#fff);animation:ca-pulse 1s ease-in-out infinite}
.ca-mcp-dot{width:7px;height:7px;border-radius:999px;flex:none}
.ca-mcp-dot-ok{background:var(--dsw-alias-state-success-primary,#16a34a)}
.ca-mcp-dot-err{background:var(--dsw-alias-state-error-primary,#dc2626)}
.ca-mcp-dot-idle{background:var(--dsw-alias-state-idle-primary,#9ca3af)}

/* DSH-Native Hub Orchestration Tool Cards */
.ca-tool-card{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1,transparent);margin:3px 0;overflow:hidden;font-size:12.5px}
.ca-tool-head{display:flex;align-items:center;gap:7px;min-height:34px;padding:5px 10px;cursor:pointer;transition:background .1s ease}
.ca-tool-head:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ca-tool-ico{display:inline-flex;align-items:center;justify-content:center;flex:none}
.ca-tool-title{font-weight:500;color:var(--dsw-alias-label-primary);white-space:nowrap;flex:none}
.ca-tool-chip{padding:1px 6px;border-radius:5px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.08));color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap;flex:none;max-width:160px;overflow:hidden;text-overflow:ellipsis}
.ca-tool-summary{color:var(--dsw-alias-label-tertiary);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.ca-tool-right{display:flex;align-items:center;gap:6px;margin-left:auto;flex:none}
.ca-tool-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}
.ca-tool-status{display:inline-flex;align-items:center;gap:4px;font-size:11.5px;white-space:nowrap}
.ca-tool-status-run{color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.ca-tool-status-ok{color:var(--dsw-alias-state-success-primary,#16a34a)}
.ca-tool-status-err{color:var(--dsw-alias-state-error-primary,#dc2626)}
.ca-tool-open-btn{height:22px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1));border-radius:6px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .1s ease}
.ca-tool-open-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ca-tool-open-subtle{border-color:transparent;color:var(--dsw-alias-label-secondary)}
.ca-tool-chev-btn{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.ca-tool-chev-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ca-tool-body{display:flex;flex-direction:column;gap:8px;padding:9px 11px 10px;border-top:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.03))}
.ca-tool-section{display:flex;flex-direction:column;gap:3px}
.ca-tool-sec-label{font-size:11px;font-weight:500;color:var(--dsw-alias-label-tertiary)}
.ca-tool-pre{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;max-height:240px;overflow-y:auto}

/* Agent-Aware Composer Permission Picker & Settings Matrix */
.ca-perm-anchor{display:inline-flex;align-items:center;min-width:0}
.ca-perm-trigger{display:inline-flex;align-items:center;gap:5px;height:28px;max-width:210px;padding:0 6px 0 7px;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:400;white-space:nowrap;cursor:pointer;transition:background .12s ease,color .12s ease}
.ca-perm-trigger:hover:not(:disabled),.ca-perm-trigger-open{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ca-perm-trigger-custom{color:var(--dsw-alias-label-primary)}
.ca-perm-trigger:disabled{opacity:.5;cursor:default}
.ca-perm-trigger-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.ca-perm-panel{position:fixed;z-index:1200;box-sizing:border-box;display:flex;flex-direction:column;overflow-y:auto;overscroll-behavior:contain;padding:8px;border:none;border-radius:var(--dsw-radius-lg,14px);background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-layer-1,#fff));backdrop-filter:var(--dsw-menu-backdrop-filter,none);color:var(--dsw-alias-label-primary);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent,0 8px 28px rgba(0,0,0,.12),0 0 0 1px var(--dsw-alias-border-l1));font-family:inherit;font-size:12.5px}
.ca-perm-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 4px 8px}
.ca-perm-head-left{display:flex;align-items:center;gap:6px;min-width:0}
.ca-perm-title{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);white-space:nowrap}
.ca-scope-track{display:inline-flex;gap:2px;padding:2px;border-radius:var(--dsw-radius-sm,7px);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.08))}
.ca-scope-btn{height:20px;padding:0 7px;border:none;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer}
.ca-scope-btn-on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,.06)}

.ca-perm-list{display:flex;flex-direction:column;gap:2px}
.ca-perm-opt{display:flex;align-items:center;gap:8px;width:100%;padding:7px 8px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;transition:background .1s ease}
.ca-perm-opt:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.ca-perm-opt:disabled{opacity:.5;cursor:default}
.ca-perm-opt-copy{display:flex;flex-direction:column;min-width:0;flex:1;gap:2px}
.ca-perm-opt-top{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.ca-perm-opt-name{font-size:12.5px;font-weight:400;white-space:nowrap}
.ca-perm-opt-sel .ca-perm-opt-name{font-weight:500}
.ca-perm-danger{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary,#d97706))}
.ca-perm-flag{padding:1px 6px;border-radius:5px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.08));color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:170px}
.ca-perm-opt-desc{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary)}

.ca-perm-matrix{display:flex;flex-direction:column;gap:6px;margin-top:8px;padding:8px 4px 2px;border-top:1px solid var(--dsw-alias-border-l1)}
.ca-perm-matrix-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ca-perm-matrix-label{font-size:11.5px;color:var(--dsw-alias-label-tertiary);min-width:28px;flex:none}
.ca-perm-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;padding:8px 4px 2px;border-top:1px solid var(--dsw-alias-border-l1)}
.ca-perm-foot-label{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.ca-perm-dsh-quick{display:inline-flex;gap:3px}
.ca-perm-mini-btn{height:22px;padding:0 7px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer}
.ca-perm-mini-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ca-perm-mini-btn-on{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:500}

.ca-set-perm-row{display:flex;flex-direction:column;gap:8px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.ca-set-perm-row:last-child{border-bottom:none;padding-bottom:0}
.ca-set-perm-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.ca-set-perm-matrix{display:flex;flex-direction:column;gap:6px;padding-left:2px}
.ca-advisor-bar{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ca-set-advisor-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l1)}
.ca-advisor-select{flex:1;min-width:0;height:26px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.ca-trigger-advisor{padding:1px 5px;border-radius:5px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.09));color:var(--dsw-alias-label-secondary);font-size:10.5px;white-space:nowrap;max-width:96px;overflow:hidden;text-overflow:ellipsis}

/* Per-Agent On-Demand Integration Manager */
.ca-rt-list{display:flex;flex-direction:column;margin-top:8px}
.ca-rt-row{display:flex;flex-direction:column;gap:8px;padding:9px 0;border-top:1px solid var(--dsw-alias-border-l1)}
.ca-rt-row:first-child{border-top:none;padding-top:2px}
.ca-rt-row-off{opacity:.76}
.ca-rt-main{display:flex;align-items:center;justify-content:space-between;gap:10px}
.ca-rt-left{display:flex;align-items:center;gap:9px;min-width:0;flex:1}
.ca-rt-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.ca-rt-title-line{display:flex;flex-wrap:wrap;align-items:center;gap:4px 7px;min-width:0}
.ca-rt-name{font-size:13px;font-weight:500;color:var(--dsw-alias-label-primary);white-space:nowrap}
.ca-rt-badge{padding:1px 6px;border-radius:999px;font-size:10.5px;font-weight:500;white-space:nowrap}
.ca-rt-badge-ok{background:rgba(22,163,74,.12);color:var(--dsw-alias-state-success-primary,#16a34a)}
.ca-rt-badge-warn{background:rgba(217,119,6,.12);color:var(--dsw-alias-state-warn-primary,#d97706)}
.ca-rt-badge-muted{background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.1));color:var(--dsw-alias-label-tertiary)}
.ca-rt-path{font-size:11px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.ca-cli-pkg{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap;margin-left:25px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.ca-cli-check{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;margin-top:10px;color:var(--dsw-alias-label-secondary);font-size:12px}
.ca-cli-new,.ca-cli-reminder{color:var(--dsw-alias-brand-primary,#4d6bfe);background:rgba(77,107,254,.09)}
.ca-cli-reminder{padding:7px 10px;border-radius:8px;margin-bottom:10px;line-height:1.5}
.ca-dock-pill[data-cli-update]{position:relative}
.ca-dock-pill[data-cli-update]::after{content:'';position:absolute;top:2px;left:2px;border-radius:50%;width:5px;height:5px;background:var(--dsw-alias-brand-primary,#4d6bfe)}
.ca-cli-source,.ca-cli-running{display:flex;align-items:center;flex-wrap:wrap;gap:5px}
.ca-cli-source{flex:1 1 155px;min-width:0;overflow-wrap:anywhere}
.ca-cli-ver{font-size:11px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}
.ca-cli-confirm{flex-basis:100%;display:grid;gap:6px;min-width:0;padding:12px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.08));border-radius:9px;overflow-wrap:anywhere}
.ca-cli-confirm .ca-rt-actions{justify-content:flex-end}
.ca-cli-note{flex-basis:100%;overflow-wrap:anywhere}
.ca-cli-pkg .ca-cli-install,.ca-cli-running{color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.ca-cli-pkg .ca-cli-uninstall,.ca-cli-failed{color:var(--dsw-alias-state-danger-primary,#d64b44)}
.ca-cli-ok{color:var(--dsw-alias-state-success-primary,#16a34a)}
@media(max-width:640px){.ca-cli-pkg{margin-left:0}.ca-cli-confirm .ca-rt-actions{justify-content:flex-start}}
.ca-rt-actions{display:flex;align-items:center;gap:8px;flex:none}
.ca-rt-path-btn{height:24px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap}
.ca-rt-path-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ca-rt-path-btn:disabled{opacity:.5;cursor:default}
.ca-switch{position:relative;width:34px;height:20px;padding:0;border:none;border-radius:999px;background:var(--dsw-alias-border-l2,rgba(128,128,128,.3));cursor:pointer;transition:background .15s ease;flex:none}
.ca-switch:disabled{opacity:.5;cursor:default}
.ca-switch-on{background:var(--dsw-alias-state-business-primary,#4d6bfe)}
.ca-switch-thumb{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.22);transition:transform .15s ease}
.ca-switch-on .ca-switch-thumb{transform:translateX(14px)}
.ca-rt-editor{display:flex;align-items:center;gap:6px;padding-left:25px}
.ca-rt-input{flex:1;min-width:0;height:28px;padding:0 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.ca-rt-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.ca-rt-save-btn{height:28px;padding:0 10px;border:none;border-radius:7px;background:var(--dsw-alias-state-business-primary,#4d6bfe);color:#fff;font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap}
.ca-rt-save-btn:disabled{opacity:.5;cursor:default}

/* Shared helpers */
.ca-empty{padding:14px 12px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:12px}
.ca-err-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:4px 6px;padding:6px 8px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(220,38,38,.08));color:var(--dsw-alias-state-error-primary,#dc2626);font-size:11.5px}
.ca-link-btn{border:none;background:transparent;color:inherit;text-decoration:underline;cursor:pointer;font:inherit;font-weight:500}
.ca-plugin-tool-chips{display:flex;flex-wrap:wrap;gap:5px}

/* Desktop-neutral helper wrappers for redesigned mobile UI */
.ca-agent-menu-scroll{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow-y:auto;overscroll-behavior:contain}
.ca-agent-opt-ico{display:contents}
.ca-dock-pill-main{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;overflow:hidden;flex:0 0 auto}
.ca-dock-pill-main>:first-child{flex:none}
.ca-dock-text:has(.ca-quota-value){display:inline-flex;align-items:baseline}
.ca-quota-prefix,.ca-quota-rest{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre}
.ca-quota-value{flex:none;margin-inline-start:.3em}
.ca-quota-rest{flex-shrink:12}
.ca-mini-space{display:flex;width:26px;flex:0 1 26px;min-width:0;overflow:hidden;container:ca-mini / inline-size}
@container ca-mini (width < 26px){.ca-mini-bar{display:none}}
.ca-dock-hero-chev{display:none;flex:none;color:var(--dsw-alias-label-tertiary);font-size:15px;line-height:1;margin-left:4px}
.ca-quota-head-actions{display:inline-flex;align-items:center;gap:6px;flex:none}
.ca-perm-head-right{display:inline-flex;align-items:center;gap:6px;flex:none}
.ca-rt-top{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
.ca-rt-id{display:flex;align-items:center;gap:9px;min-width:0;flex:1}
.ca-rt-ico-well{display:inline-flex;align-items:center;justify-content:center;flex:none}
.ca-rt-subrow{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-left:25px;min-width:0}
.ca-sheet-top{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:2px 16px 10px;border-bottom:0.5px solid var(--dsw-alias-border-l1);margin-bottom:4px;flex:none}
.ca-sheet-title-wrap{display:inline-flex;align-items:center;gap:8px;min-width:0}
.ca-sheet-title{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary)}
.ca-sheet-close{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:none;border-radius:999px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.1));color:var(--dsw-alias-label-secondary);font-size:18px;line-height:1;cursor:pointer;flex:none;transition:background .12s ease,color .12s ease}
.ca-sheet-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}

/* Mobile Responsive & Bottom Sheet Adaptation */
@keyframes ca-fade-in{from{opacity:0}to{opacity:1}}
@keyframes ca-sheet-up{from{transform:translateY(100%)}to{transform:translateY(0)}}
.ca-sheet-backdrop{position:fixed;inset:0;z-index:1190;background:rgba(0,0,0,.4);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);animation:ca-fade-in .16s ease;touch-action:none}
.ca-bottom-sheet{position:fixed !important;left:0 !important;right:0 !important;top:auto !important;bottom:0 !important;width:100% !important;max-width:100vw !important;max-height:min(82dvh,calc(100dvh - 48px)) !important;border-radius:20px 20px 0 0 !important;border-top:0.5px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1)) !important;padding:0 0 max(16px,env(safe-area-inset-bottom)) 0 !important;box-shadow:0 -10px 36px rgba(0,0,0,.18),0 0 0 0.5px var(--dsw-alias-border-l1) !important;z-index:1200;box-sizing:border-box;animation:ca-sheet-up .22s cubic-bezier(.22,1,.36,1)}
.ca-sheet-handle{width:40px;height:4px;border-radius:999px;background:var(--dsw-alias-border-l3,rgba(128,128,128,.35));margin:9px auto 8px;flex:none}

/* Honor DSH composer compact CSS custom property when the row runs out of space */
.ca-trigger-model{display:var(--dsh-composer-model-text-display,inline-block);min-width:0;flex:0 1 auto}
.ca-trigger-effort{display:var(--dsh-composer-model-text-display,inline-block)}
.ca-trigger-advisor{display:var(--dsh-composer-model-text-display,inline-block)}

@container (max-width: 460px){
  .ca-perm-trigger-label{display:none}
  .ca-perm-trigger{height:32px;padding:0 7px 0 8px;gap:3px;border-radius:999px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.07));max-width:none}
  .ca-trigger-effort,.ca-trigger-advisor{display:none}
  .ca-trigger{height:32px;max-width:clamp(116px,52cqi,192px);padding:0 8px 0 9px;gap:4px;border-radius:999px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.07));font-size:12.5px}
}

@media (max-width: 640px),(pointer: coarse){
  .ca-agent-opt,.ca-model-row,.ca-perm-opt{min-height:46px;padding:10px 12px}
  .ca-effort-pill{height:34px;padding:0 12px;font-size:13px}
  .ca-search-input,.ca-rt-input,.ca-advisor-select{font-size:16px}
}

@media (max-width: 640px){
  /* Hero unified context deck — aligned edge-to-edge with composer card */
  :has(> [data-slot="conversation.hero.agentPreset"]){
    flex:0 0 auto !important;
    height:auto !important;
    min-height:max-content !important;
    margin:10px var(--dsh-composer-side-clearance,16px) 2px !important;
    padding:0 !important;
    gap:0 !important;
    flex-wrap:wrap !important;
    align-items:stretch !important;
    border-radius:16px !important;
    border:0.5px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1)) !important;
    background:var(--dsw-alias-bg-layer-1,var(--dsw-specific-input-major,#fff)) !important;
    box-shadow:0 1px 3px rgba(0,0,0,.03),0 4px 12px rgba(0,0,0,.02) !important;
    overflow:clip !important;
  }
  :has(> [data-slot="conversation.hero.agentPreset"]) > button{
    flex:1 1 0 !important;
    min-width:0 !important;
    max-width:none !important;
    height:42px !important;
    padding:0 8px 0 13px !important;
    border-radius:0 !important;
    justify-content:flex-start !important;
    font-size:13.5px !important;
    font-weight:500 !important;
  }
  :has(> [data-slot="conversation.hero.agentPreset"]) > [data-slot="conversation.hero.agentPreset"] > .ca-agent-anchor{
    flex:0 1 auto !important;
    max-width:54% !important;
    margin-left:auto !important;
    padding:6px 8px 6px 4px !important;
    align-self:center;
  }
  .ca-hero-agent-btn{
    height:30px;
    max-width:100%;
    padding:0 9px 0 10px;
    border-radius:999px;
    background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.08));
    border:0.5px solid var(--dsw-alias-border-l1);
    font-size:12.5px;
    font-weight:500;
    gap:5px;
  }
  :has(> [data-slot="conversation.hero.options"]){
    flex:1 1 100% !important;
    width:100% !important;
    box-sizing:border-box !important;
    margin-left:0 !important;
    padding:6px 10px !important;
    border-top:0.5px solid var(--dsw-alias-border-l1) !important;
    background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.035)) !important;
    display:flex !important;
    flex-wrap:wrap !important;
    align-items:center !important;
    justify-content:space-between !important;
    gap:6px 8px !important;
    min-height:36px !important;
    max-width:100% !important;
  }
  /* Override DSH WorktreeToggle @media (max-width: 600px) column stack */
  :has(> [data-slot="conversation.hero.options"]) [data-forge-worktree]{
    display:inline-flex !important;
    flex-direction:row !important;
    align-items:center !important;
    flex-wrap:nowrap !important;
    gap:4px !important;
    min-width:0 !important;
    flex:0 1 auto !important;
    max-width:100% !important;
  }
  :has(> [data-slot="conversation.hero.options"]) [data-forge-worktree] [data-forge-current-branch],
  :has(> [data-slot="conversation.hero.options"]) [data-forge-worktree] [data-forge-base-branch]{
    height:24px !important;
    padding:0 7px !important;
    max-width:96px !important;
    border-radius:6px !important;
    background:var(--dsw-alias-bg-layer-1,#fff) !important;
    border:0.5px solid var(--dsw-alias-border-l1) !important;
    font-size:12px !important;
    gap:4px !important;
    box-sizing:border-box !important;
  }
  :has(> [data-slot="conversation.hero.options"]) [data-forge-worktree] label{
    height:24px !important;
    padding:0 4px !important;
    font-size:12px !important;
    gap:5px !important;
    flex:none !important;
  }
  /* Hero quota/balance pill: compact capsule alongside Worktree */
  :has(> [data-slot="conversation.hero.options"]) [data-cli-agents-quota="hero"]{
    margin-left:auto;
    flex:0 1 auto;
  }
  :has(> [data-slot="conversation.hero.options"]) [data-cli-agents-quota="hero"] .ca-dock-pill{
    height:24px;
    padding:0 8px;
    border-radius:999px;
    background:var(--dsw-alias-bg-layer-1,#fff);
    border:0.5px solid var(--dsw-alias-border-l1);
    font-size:11.5px;
    gap:5px;
  }
  :has(> [data-slot="conversation.hero.options"]) [data-cli-agents-quota="hero"] .ca-dock-pill-main{
    gap:5px;
  }
  /* Hero quota/balance strip when NO Worktree is present: full-width clean row */
  :has(> [data-slot="conversation.hero.options"]):not(:has([data-forge-worktree])) [data-cli-agents-quota="hero"]{
    width:100%;
    margin-left:0;
    flex:1 1 100%;
  }
  :has(> [data-slot="conversation.hero.options"]):not(:has([data-forge-worktree])) [data-cli-agents-quota="hero"] .ca-dock-pill{
    width:100%;
    justify-content:space-between;
    background:transparent;
    border:none;
    padding:0 2px;
    height:24px;
    font-size:12px;
  }
  :has(> [data-slot="conversation.hero.options"]):not(:has([data-forge-worktree])) [data-cli-agents-quota="hero"] .ca-dock-hero-chev{
    display:inline-flex;
  }

  /* Composer card polish & eliminate empty hero phantom scrollbar */
  [data-composer-card]{
    border-radius:20px !important;
    padding-top:10px !important;
  }
  [data-content-phase="hero"] [data-composer-card] [data-input-scroll] [contenteditable]{
    min-height:60px !important;
  }
  [data-content-phase="hero"] [data-composer-card] [data-input-scroll]:has([data-composer-placeholder]){
    overflow-y:hidden !important;
  }

  /* Active conversation header pill & single-row scrollable telemetry dock */
  .ca-header-badge{
    height:28px;
    max-width:124px;
    padding:0 8px 0 7px;
    border-radius:999px;
    background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.08));
    border:0.5px solid var(--dsw-alias-border-l1);
    font-size:12px;
    font-weight:500;
    gap:4px;
  }
  [data-composer-dock],
  :has(> [data-slot="conversation.composer.dock"]){
    flex-wrap:nowrap !important;
    justify-content:flex-start !important;
    overflow-x:auto !important;
    overflow-y:hidden !important;
    scrollbar-width:none !important;
    -webkit-overflow-scrolling:touch !important;
    width:100% !important;
    max-width:100% !important;
    box-sizing:border-box !important;
    gap:6px !important;
    padding:6px 2px 2px !important;
  }
  [data-composer-dock]::-webkit-scrollbar,
  :has(> [data-slot="conversation.composer.dock"])::-webkit-scrollbar{
    display:none !important;
  }
  [data-composer-dock] > *,
  [data-composer-dock] [data-slot="conversation.composer.dock"],
  [data-composer-dock] [data-slot="conversation.composer.dock"] > *,
  [data-composer-dock] [data-composer-stat],
  [data-composer-dock] .ca-dock-anchor,
  [data-composer-dock] .ca-dock-pill,
  [data-composer-dock] .ca-dock-text,
  :has(> [data-slot="conversation.composer.dock"]) > *{
    flex:0 0 auto !important;
    white-space:nowrap !important;
    max-width:none !important;
  }
  [data-composer-dock] .ca-dock-pill{
    height:24px;
    padding:0 8px;
    border-radius:999px;
    background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.06));
    border:0.5px solid var(--dsw-alias-border-l1);
    gap:4px;
    max-width:none;
  }
  [data-composer-dock] [data-composer-stat] > button,
  [data-composer-dock] [data-composer-stat] > span{
    white-space:nowrap !important;
    max-width:none !important;
  }
  .ca-dock-pill{padding:2px 6px;gap:4px;max-width:100%}
  .ca-dock-text{max-width:168px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px}

  /* Native-grade Bottom Sheets */
  .ca-bottom-sheet.ca-agent-menu{padding-left:0 !important;padding-right:0 !important;overflow:hidden !important}
  .ca-bottom-sheet .ca-sheet-top{position:sticky;top:0;z-index:2;background:var(--dsw-menu-surface-fill,var(--dsw-alias-bg-layer-1,#fff))}
  .ca-bottom-sheet .ca-sheet-close{position:relative;z-index:3}
  .ca-bottom-sheet .ca-menu-sec-label{padding:10px 16px 6px;font-size:11.5px}
  .ca-bottom-sheet .ca-menu-divider{margin:6px 16px}
  .ca-bottom-sheet .ca-agent-opt{min-height:52px;margin:1px 8px;width:calc(100% - 16px);padding:8px 10px;border-radius:12px;gap:12px}
  .ca-bottom-sheet .ca-agent-opt-ico{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:9px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.09));flex:none}
  .ca-bottom-sheet .ca-agent-opt-sel{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d6bfe) 9%,transparent)}
  .ca-bottom-sheet .ca-agent-opt-name{font-size:14px;font-weight:500}
  .ca-bottom-sheet .ca-agent-opt-desc{font-size:12px}

  .ca-bottom-sheet.ca-picker-panel{padding-left:0 !important;padding-right:0 !important}
  .ca-bottom-sheet .ca-picker-head{padding:4px 16px 10px;border-bottom:0.5px solid var(--dsw-alias-border-l1);gap:8px}
  .ca-bottom-sheet .ca-picker-head-title{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary)}
  .ca-bottom-sheet .ca-picker-head-count{margin-left:auto;margin-right:2px;font-size:12px}
  .ca-bottom-sheet .ca-search-wrap{margin:10px 14px 6px;padding:8px 12px;border-bottom:none;border-radius:10px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.09))}
  .ca-bottom-sheet .ca-model-list{padding:4px 8px 8px}
  .ca-bottom-sheet .ca-model-row{min-height:46px;padding:9px 12px;border-radius:12px}
  .ca-bottom-sheet .ca-model-row-hl:not(.ca-model-row-selected){background:transparent}
  .ca-bottom-sheet .ca-model-row-selected{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d6bfe) 9%,transparent)}
  .ca-bottom-sheet .ca-effort-bar{padding:10px 14px 4px}
  .ca-bottom-sheet .ca-effort-pills{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;padding:3px;border-radius:10px}
  .ca-bottom-sheet .ca-effort-pill{height:34px;border-radius:8px;padding:0 6px;text-align:center}

  .ca-bottom-sheet.ca-perm-panel{padding-left:14px !important;padding-right:14px !important}
  .ca-bottom-sheet .ca-perm-head{padding:2px 2px 10px;border-bottom:0.5px solid var(--dsw-alias-border-l1);margin-bottom:8px;flex-wrap:wrap;gap:8px}
  .ca-bottom-sheet .ca-perm-title{font-size:15px}
  .ca-bottom-sheet .ca-scope-btn{height:28px;padding:0 10px;font-size:12px;border-radius:7px}
  .ca-bottom-sheet .ca-perm-list{gap:6px}
  .ca-bottom-sheet .ca-perm-opt{min-height:50px;padding:10px 12px;border-radius:12px;border:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.03))}
  .ca-bottom-sheet .ca-perm-opt-sel{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d6bfe) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d6bfe) 8%,transparent)}
  .ca-bottom-sheet .ca-perm-matrix .ca-effort-pills{display:flex;flex-wrap:wrap;gap:4px}

  .ca-bottom-sheet.ca-quota-panel{padding:0 16px max(16px,env(safe-area-inset-bottom)) 16px !important}
  .ca-bottom-sheet .ca-quota-head{padding:2px 0 10px;margin-bottom:12px;border-bottom:0.5px solid var(--dsw-alias-border-l1)}
  .ca-bottom-sheet .ca-quota-title{font-size:15px}
  .ca-bottom-sheet .ca-cost-hero{font-size:18px;font-weight:700}
  .ca-bottom-sheet .ca-qbar-track{height:6px}
  .ca-bottom-sheet .ca-qcard-ext-link{height:36px;padding:0 12px;border-radius:10px;font-size:12.5px}

  /* Hub orchestration tool cards */
  .ca-tool-head{flex-wrap:wrap;row-gap:4px;padding:8px 10px}
  .ca-tool-summary{order:3;flex:1 1 100%}
  .ca-tool-right{margin-left:auto}
  .ca-tool-open-btn{height:28px;padding:0 10px;font-size:12px;border-radius:8px}

  /* Compact settings controls for touch input. */
  .ca-set-head{flex-direction:column;align-items:stretch;gap:10px}
  .ca-set-head-actions{display:flex;width:100%}
  .ca-set-refresh{width:100%;height:38px;border-radius:10px;justify-content:center;font-size:13px;font-weight:500}
  .ca-set-card{padding:14px;border-radius:14px}
  .ca-set-card-head{flex-wrap:wrap;gap:6px}
  .ca-rt-list{gap:8px;margin-top:4px}
  .ca-rt-row,.ca-rt-row:first-child{padding:11px 12px;border-radius:12px;border:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.04))}
  .ca-rt-ico-well{width:30px;height:30px;border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);border:0.5px solid var(--dsw-alias-border-l1)}
  .ca-rt-title-line{flex-wrap:wrap;gap:3px 6px}
  .ca-rt-subrow{padding-left:0;gap:8px}
  .ca-rt-path{flex:1;min-width:0}
  .ca-rt-editor{padding-left:0;flex-wrap:wrap}
  .ca-rt-input{flex:1 1 100%;height:38px;border-radius:9px}
  .ca-rt-save-btn,.ca-rt-path-btn{height:30px;border-radius:8px}
  .ca-agent-usage-row{flex-wrap:wrap;gap:6px}
  .ca-set-perm-head{flex-wrap:wrap;gap:6px}
  .ca-set-advisor-row{flex-direction:column;align-items:stretch;gap:6px}
  .ca-advisor-bar{flex-wrap:wrap;gap:6px}
  .ca-perm-flag{max-width:100%}
  .ca-advisor-select{flex:0 0 auto;max-width:100% !important;width:100%;box-sizing:border-box;height:38px;border-radius:8px}
  .ca-perm-foot{flex-wrap:wrap;gap:6px}
}

/* The plugin detail column can be narrow even on a desktop monitor. */
@container ca-settings (max-width: 580px){
  .ca-kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ca-set-card{padding:12px}
  .ca-set-head-copy,.ca-set-head-actions,.ca-set-card-id,.ca-qcard-badges{min-width:0;max-width:100%;flex-wrap:wrap}
  .ca-rt-editor,.ca-rt-subrow,.ca-rt-actions,.ca-agent-usage-row,.ca-set-perm-head,.ca-set-advisor-row,.ca-perm-foot{flex-wrap:wrap;padding-left:0}
  .ca-rt-path,.ca-rt-input{min-width:0;flex:1 1 140px}
  .ca-cli-pkg{margin-left:0}
  .ca-advisor-select{max-width:100%;box-sizing:border-box}
}
@media (max-width: 420px){
  .ca-mini-space{display:none}
}

/* Built-in AI Browser Right-Sidebar Panel & 60 FPS Virtual Cursor Viewport */
.ca-ab-root{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary)}
.ca-ab-tabs{display:flex;align-items:center;gap:4px;padding:6px 8px 0;overflow-x:auto;scrollbar-width:none;border-bottom:0.5px solid var(--dsw-alias-border-l1);flex:none}
.ca-ab-tabs::-webkit-scrollbar{display:none}
.ca-ab-tab{display:inline-flex;align-items:center;gap:6px;max-width:170px;height:28px;padding:0 8px 0 10px;border:none;border-radius:8px 8px 0 0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;flex:none}
.ca-ab-tab:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ca-ab-tab-on{background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:0 -1px 0 var(--dsw-alias-border-l1) inset}
.ca-ab-tab-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ca-ab-tab-pin{font-size:11px;line-height:1;opacity:.45;padding:0 1px;flex:none}
.ca-ab-tab-pin:hover{opacity:1}
.ca-ab-tab-pin-on{opacity:1;color:#d97706}
.ca-ab-tab-x{font-size:14px;line-height:1;opacity:.65;padding:0 2px}
.ca-ab-tab-x:hover{opacity:1}
.ca-ab-tab-add{width:26px;height:26px;border:none;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:16px;cursor:pointer;flex:none}
.ca-ab-tab-add:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}

.ca-ab-bar{display:flex;align-items:center;gap:5px;padding:7px 8px;border-bottom:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base,#fff);flex:none}
.ca-ab-ico-btn{display:inline-flex;align-items:center;justify-content:center;min-width:28px;height:28px;padding:0 6px;border:none;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13.5px;cursor:pointer;flex:none;transition:background .12s ease,color .12s ease}
.ca-ab-ico-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.ca-ab-ico-btn:disabled{opacity:.38;cursor:default}
.ca-ab-ico-on{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d6bfe) 14%,transparent);color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.ca-ab-stop-btn{color:var(--dsw-alias-state-error-primary,#dc2626)}
.ca-ab-url-form{flex:1;min-width:0;display:flex}
.ca-ab-url-input{flex:1;min-width:0;height:28px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1));border-radius:999px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.07));color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;outline:none}
.ca-ab-url-input:focus{border-color:var(--dsw-alias-state-business-primary,#4d6bfe);background:var(--dsw-alias-bg-layer-1,#fff)}
.ca-ab-status-strip{display:flex;flex-wrap:wrap;align-items:center;gap:3px 10px;padding:5px 9px;border-bottom:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.04));color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.35;flex:none}
.ca-ab-status-strip strong{font-weight:600;color:var(--dsw-alias-label-secondary)}
.ca-ab-status-error{color:var(--dsw-alias-state-error-primary,#dc2626) !important}
.ca-ab-status-warn{color:var(--dsw-alias-state-warn-label,#b45309) !important}

.ca-ab-human-banner{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 12px;background:rgba(217,119,6,.12);border-bottom:0.5px solid rgba(217,119,6,.3);flex:none}
.ca-ab-human-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:5px;flex:none}
.ca-ab-human-copy{display:flex;flex-direction:column;gap:2px;min-width:0;font-size:12px}
.ca-ab-human-copy strong{color:var(--dsw-alias-state-warn-label,#b45309);font-size:12.5px}
.ca-ab-human-copy span{color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ca-ab-human-btn{height:28px;padding:0 12px;border:none;border-radius:999px;background:var(--dsw-alias-state-business-primary,#4d6bfe);color:#fff;font:inherit;font-size:12px;font-weight:500;cursor:pointer;white-space:nowrap;flex:none}
.ca-ab-human-btn:hover{filter:brightness(1.06)}
.ca-ab-human-secondary{background:transparent;color:var(--dsw-alias-label-secondary);border:0.5px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1))}
.ca-ab-human-danger{background:rgba(220,38,38,.9)}

.ca-ab-err{margin:6px 8px 0;flex:none}
.ca-ab-stage{position:relative;flex:1 1 auto;min-height:180px;min-width:0;background:var(--dsw-alias-bg-module-platform,#0f172a0d);overflow:hidden;outline:none;display:flex;align-items:center;justify-content:center}
.ca-ab-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;cursor:pointer;touch-action:manipulation}
.ca-ab-anim-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none;z-index:2}

.ca-ab-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px 22px;text-align:center;color:var(--dsw-alias-label-secondary);max-width:340px}
.ca-ab-empty-title{font-size:14.5px;font-weight:600;color:var(--dsw-alias-label-primary)}
.ca-ab-empty-desc{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-tertiary)}
.ca-ab-start-btn{margin-top:4px;height:34px;padding:0 16px;border:none;border-radius:999px;background:var(--dsw-alias-state-business-primary,#4d6bfe);color:#fff;font:inherit;font-size:13px;font-weight:500;cursor:pointer}
.ca-ab-keybar{display:flex;align-items:center;gap:5px;padding:7px 8px;border-top:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base,#fff);flex:none}

.ca-ab-set-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:0.5px solid var(--dsw-alias-border-l1)}
.ca-ab-set-row:last-of-type{border-bottom:none}
.ca-ab-set-path-row{padding-left:0 !important;padding-bottom:6px}
.ca-ab-set-editor{padding-left:0 !important;margin-bottom:6px}
.ca-ab-idle-select{flex:0 0 auto !important;width:110px !important}
.ca-ab-set-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:6px}
.ca-ab-status-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:3px 14px;margin:8px 0 4px;padding:8px 10px;border-radius:9px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.06));font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.ca-ab-set-textarea{min-height:52px;padding:6px 10px;resize:vertical;line-height:1.45}
.ca-ab-data-box{margin:12px 0 4px;padding:10px 12px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-module-platform,rgba(128,128,128,.035));display:flex;flex-direction:column;gap:5px}
.ca-ab-danger-note{margin-top:6px;padding:8px 10px;border:0.5px solid rgba(220,38,38,.32);border-radius:8px;background:rgba(220,38,38,.07);color:var(--dsw-alias-state-error-primary,#b91c1c);font-size:11.5px;line-height:1.5}
@media (max-width: 640px){
  .ca-ab-url-input{font-size:16px;height:34px}
  .ca-ab-ico-btn{min-width:32px;height:32px}
  .ca-ab-human-banner{flex-wrap:wrap}
  .ca-ab-human-actions{width:100%;justify-content:flex-start}
  .ca-ab-tab{max-width:150px}
  .ca-ab-set-row:has(.ca-ab-idle-select){flex-direction:column;align-items:stretch;gap:6px}
  .ca-ab-idle-select{width:100% !important;box-sizing:border-box}
}
`

    return {
      inject: ['slots', 'sessions', 'connection'],
      apply(ctx) {
        const style = document.createElement('style')
        style.dataset.plugin = 'dsh-agents-hub'
        style.textContent = CSS
        document.head.appendChild(style)
        ctx.effect(() => () => { style.remove() })

        const quotaStore = createQuotaStore(ctx)
        const balanceStore = createDshBalanceStore(ctx)
        const usageStore = createUsageStore(ctx)
        const mcpToolsStore = createMcpToolsStore(ctx)
        const permissionStore = createPermissionStore(ctx)
        const runtimeStatusStore = createRuntimeStatusStore(ctx)
        const presetStore = createPresetStore(ctx)
        const aiBrowserStore = createAiBrowserStore(ctx)

        const warmTimer = setTimeout(() => {
          void runtimeStatusStore.load()
          void runtimeStatusStore.checkUpdates()
          void quotaStore.load(false)
          void balanceStore.load(false)
          void usageStore.load()
          void mcpToolsStore.load()
          void permissionStore.load()
          void presetStore.load()
          void aiBrowserStore.loadStatus()
        }, 350)
        const interval = setInterval(() => {
          if (document.visibilityState === 'visible') void quotaStore.load(false)
        }, 120_000)
        const updateInterval = setInterval(() => {
          if (document.visibilityState === 'visible') void runtimeStatusStore.checkUpdates()
        }, 6 * 3600_000)
        const onReset = ctx.on('connection/reset', () => {
          void runtimeStatusStore.load()
          void runtimeStatusStore.checkUpdates()
          void quotaStore.load(false)
          void balanceStore.load(false)
          void usageStore.load()
          void mcpToolsStore.load()
          void permissionStore.load()
          void presetStore.load()
        })
        const onAccountChange = ctx.on('account-ui/change', () => {
          balanceStore.syncFromAccountUi()
        })
        ctx.effect(() => () => {
          clearTimeout(warmTimer)
          clearInterval(interval)
          clearInterval(updateInterval)
          if (typeof onReset === 'function') onReset()
          if (typeof onAccountChange === 'function') onAccountChange()
        })

        // 1 & 2 & 3: Orca Primary Agent Switcher (Hero + Header) + Agent-Scoped Model/Effort Picker
        ctx.inject(['slots', 'modelDirectories', 'sessions'], (scope) => {
          const models = scope.modelDirectories
          const sessions = scope.sessions

          const directoryPropsFor = (sessionId) => {
            if (!sessionId) return { directory: null, loadModels: null, selectModel: null }
            try {
              const directory = models.directoryFor(sessionId)
              return {
                directory: directory.store,
                loadModels: () => { directory.load().catch(() => {}) },
                selectModel: (selection) => directory.select(selection),
              }
            } catch {
              return { directory: null, loadModels: null, selectModel: null }
            }
          }

          scope.slots.inject('conversation.hero.agentPreset', () => scope.slots.register(
            {
              name: 'conversation.hero.agentPreset',
              priority: -10,
              inject: (sessionId) => ({
                ...directoryPropsFor(sessionId),
                quotaStore,
                presetStore,
                balanceStore,
                ctx,
              }),
            },
            props => h(OrcaAgentSwitcher, { ...props, variant: 'hero' }),
          ))

          scope.slots.inject('conversation.input.model', () => scope.slots.register(
            {
              name: 'conversation.input.model',
              priority: -10,
              inject: (sessionId) => {
                const directory = models.directoryFor(sessionId)
                const subagentAddr = typeof sessions.subagentAddress === 'function'
                  ? sessions.subagentAddress(sessionId)
                  : undefined
                const available = subagentAddr === undefined
                return {
                  sessionId,
                  available,
                  directory: directory.store,
                  load: () => { if (available) directory.load().catch(() => {}) },
                  select: (selection) => available ? directory.select(selection) : Promise.resolve(undefined),
                  permissionStore,
                  slots: scope.slots,
                  sessions,
                  ctx,
                }
              },
            },
            AgentScopedModelPicker,
          ))

          // 2B. Agent-Aware Composer Permission Picker (shows real Codex/Kimi/Pi/Agy native permissions!)
          scope.slots.inject('conversation.input.permission', () => scope.slots.register(
            {
              name: 'conversation.input.permission',
              inject: directoryPropsFor,
              priority: -10,
            },
            props => h(AgentAwarePermissionPicker, { ...props, permissionStore, ctx }),
          ))

          // Shadow stock `id: 'agent-preset'` with `priority: -10` so native preset badges never duplicate next to our Agent switcher!
          scope.slots.inject('conversation.session.header.actions', () => scope.slots.register(
            {
              name: 'conversation.session.header.actions',
              id: 'agent-preset',
              order: -10,
              priority: -10,
              inject: (sessionId) => ({
                ...directoryPropsFor(sessionId),
                quotaStore,
                presetStore,
                balanceStore,
                ctx,
              }),
            },
            props => h(OrcaAgentSwitcher, { ...props, variant: 'header' }),
          ))

          // Shadow stock composer mode chip (`AgentPresetComposerSeat`) on switchable non-blank sessions;
          // `OrcaAgentSwitcher` exposes the same preset choices when `agentPresetSelectable` is true.
          scope.slots.inject('conversation.input.left', () => scope.slots.register(
            {
              name: 'conversation.input.left',
              id: 'agent-preset',
              priority: -10,
            },
            () => null,
          ))

          for (const [name, id, order, align, prefer] of [
            ['conversation.hero.options', 'cli-agents-quota-hero', 10, 'right', 'bottom'],
            ['conversation.composer.dock', 'cli-agents-quota', 1, 'left', 'top'],
          ]) {
            scope.slots.inject(name, () => scope.slots.register(
              { name, id, order, inject: directoryPropsFor },
              props => h(ActiveAgentQuotaPill, { ...props, quotaStore, balanceStore, runtimeStatusStore, align, prefer }),
            ))
          }
        })

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register(
          {
            name: 'conversation.composer.dock',
            id: 'cli-agents-cost',
            order: 2,
          },
          props => h(SessionCostPill, { ...props, quotaStore, usageStore }),
        ))

        // The configuration belongs to this package's Settings tab.
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
          { name: 'plugins.bundle.config', key: 'dsh-agents-hub' },
          () => h(QuotasSettingsPage, { quotaStore, balanceStore, usageStore, mcpToolsStore, permissionStore, runtimeStatusStore, aiBrowserStore }),
        ))

        // 6. Sidebar Session Row Brand Icon + Subagent Panel Brand Status Icon
        if (ctx.sessions?.list) {
          ctx.slots.inject('sidebar.session.row.leading', () => ctx.slots.register(
            {
              name: 'sidebar.session.row.leading',
              id: 'cli-agents-row-icon',
              order: 10,
            },
            props => h(SidebarSessionAgentIcon, {
              sessionId: props.sessionId,
              sessionsList: ctx.sessions.list,
            }),
          ))

          ctx.slots.inject('conversation.session.panel.activity.item.status', () => ctx.slots.register(
            {
              name: 'conversation.session.panel.activity.item.status',
              key: 'subagents',
            },
            props => h(SubagentPanelItemStatus, {
              itemId: props.itemId,
              status: props.status,
              sessionsList: ctx.sessions.list,
            }),
          ))
        }

        // 7. Native DSH Custom Tool Cards for Cross-Agent Orchestration & MCP Bridge
        ctx.slots.inject('tool.call.toolview', () => {
          const disposers = [
            ctx.slots.register(
              { name: 'tool.call.toolview', key: 'hub_delegate' },
              props => h(HubDelegateToolCard, {
                ...props,
                ctx,
                sessionsList: ctx.sessions?.list ?? null,
              }),
            ),
            ...['hub_wait', 'hub_message', 'hub_list_agents', 'hub_team_tasks', 'dsh_list_tools', 'dsh_call_tool',
              'codex_file_change', 'codex_image_gen', 'codex_collab', ...AI_BROWSER_TOOLS].map(key =>
              ctx.slots.register(
                { name: 'tool.call.toolview', key },
                props => h(HubCompactToolCard, { ...props, ctx }),
              ),
            ),
          ]
          return () => {
            for (const d of disposers) {
              try { d() } catch { /* ignore */ }
            }
          }
        })

        ctx.inject(['uiWorkspace', 'conversation'], scope => {
          if (!scope.uiWorkspace?.forkSession || !scope.conversation?.input) return
          scope.slots.inject('conversation.chat.user-actions', () => scope.slots.register(
            { name: 'conversation.chat.user-actions', id: 'agents-hub-rewind', order: 40,
              inject: sessionId => ({ scope, sessionId }) },
            RewindAction,
          ))
          scope.slots.inject('conversation.input.dock', () => scope.slots.register(
            { name: 'conversation.input.dock', id: 'agents-hub-steering', order: 21 },
            SteerNotice,
          ))
        })

        // 8. Soft-optional Right-Sidebar AI Browser Tab (interactive live Screencast + 60 FPS virtual cursor)
        ctx.inject(['sidebarRight', 'sidebarRightTabs'], (sbCtx) => {
          if (!sbCtx?.sidebarRight || !sbCtx?.sidebarRightTabs || typeof sbCtx.sidebarRightTabs.register !== 'function') return
          const disposeType = sbCtx.sidebarRightTabs.register({
            id: AI_BROWSER_TAB_ID,
            kind: AI_BROWSER_KIND,
            multiple: false,
            keepMounted: true,
            priority: 'extension',
            title: () => 'AI 浏览器',
            guide: [{
              id: 'ai-browser',
              order: 35,
              title: () => 'AI 浏览器',
              description: () => '实时观看与接管 AI 操作的浏览器（60 FPS 动效）',
              icon: BrowserSparkleIcon,
            }],
          })
          const disposeBody = sbCtx.slots.inject('sidebar.right.pane.tab', () => sbCtx.slots.register(
            { name: 'sidebar.right.pane.tab', key: AI_BROWSER_TAB_ID },
            props => h(AiBrowserBody, { ...props, aiBrowserStore }),
          ))
          const disposeTitle = sbCtx.slots.inject('sidebar.right.pane.tab.title', () => sbCtx.slots.register(
            { name: 'sidebar.right.pane.tab.title', key: AI_BROWSER_TAB_ID },
            () => h(AiBrowserTitle),
          ))
          const disposeWatcher = aiBrowserStore.startAutoOpenWatcher(() => {
            try { sbCtx.sidebarRight.openTab(AI_BROWSER_KIND) } catch { /* no active session yet */ }
          })

          sbCtx.effect(() => () => {
            disposeWatcher()
            try {
              const snap = sbCtx.sidebarRight.openTabs?.getSnapshot?.()
              if (Array.isArray(snap)) {
                for (const item of snap) {
                  if (item?.kind === AI_BROWSER_KIND && typeof sbCtx.sidebarRight.closeIn === 'function') {
                    try { sbCtx.sidebarRight.closeIn(item.sessionId, item.tabId) } catch { /* ignore */ }
                  }
                }
              }
            } catch { /* ignore */ }
            try { disposeBody?.() } catch { /* ignore */ }
            try { disposeTitle?.() } catch { /* ignore */ }
            try { disposeType?.() } catch { /* ignore */ }
          })
        })
      },
    }
  },
})
