import type { Messages } from "./messages.ts";

const STAGES: Record<string, string> = {
  plan: "plano",
  route: "roteamento",
  web: "pesquisa",
  design: "design",
  code: "código",
  test: "testes",
  review: "revisão",
};

/** How a stage ended, after "Etapa de código:". */
const OUTCOMES = {
  done: "concluída",
  skipped: "pulada",
  partial: "inacabada",
  blocked: "bloqueada",
  "awaiting-workflow": "aguardando workflows",
  decisions: "precisa de decisões",
  changes: "mudanças pedidas",
  "out-of-time": "sem tempo",
  "out-of-budget": "sem orçamento",
  failed: "falhou",
};

/** Stage names after "etapa de": "etapa de código", "etapa de revisão". */
const OF_STAGE = (stage: string) =>
  STAGES[stage] ? `etapa de ${STAGES[stage]}` : `etapa ${stage}`;

/** Items joined with commas, the last with `and`. */
const listed = (items: readonly string[], and: string): string =>
  items.length > 1 ? `${items.slice(0, -1).join(", ")} ${and} ${items.at(-1)}` : (items[0] ?? "");

const number = (digits: number) =>
  new Intl.NumberFormat("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export const ptBR: Messages = {
  locale: "pt-BR",

  money: (amount) => `US$ ${number(2).format(amount)}`,
  tokens: (count) =>
    new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 }).format(count),
  cost: (amount) => `US$ ${number(3).format(amount)}`,
  rate: (perSecond) => number(1).format(perSecond),
  dateTime: (iso) =>
    `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)} UTC`,
  of: (part, whole) => `${part} de ${whole}`,

  stage: (stage) => STAGES[stage] ?? stage,
  runTitle: ({ action, stage, revised, outcome }) => {
    const ended = outcome ? OUTCOMES[outcome] : "";
    switch (action) {
      case "plan":
        return outcome === "done"
          ? revised
            ? "Plano: revisado"
            : "Plano: escrito"
          : `Plano: ${outcome === "failed" ? "falhou" : ended}`;
      case "route":
        return outcome === "done"
          ? "Próximas etapas escolhidas"
          : `Roteamento: ${outcome === "failed" ? "falhou" : ended}`;
      case "implement":
        return `${capitalize(OF_STAGE(stage ?? "code"))}${ended ? `: ${ended}` : ""}`;
      case "record":
        return "Respostas registradas";
      case "accept":
        return outcome === "failed" ? "Workflows não aceitos" : "Workflows aceitos";
    }
  },

  heading: (state) =>
    (
      ({
        new: "Aguardando o início",
        planning: "Escrevendo o plano",
        "awaiting-decision": "Aguardando as suas decisões",
        ready: "Pronto para implementar",
        routing: "Escolhendo as próximas etapas",
        researching: "Registrando documentação de terceiros",
        designing: "Desenhando",
        coding: "Escrevendo o código",
        testing: "Testando",
        reviewing: "Revisando",
        "in-progress": "Implementando",
        "awaiting-workflow": "Aguardando um workflow",
        blocked: "Bloqueado",
        done: "Concluído",
      }) as Record<string, string>
    )[state] ?? `Trabalhando: ${state}`,
  plan: "Plano",
  pullRequest: "Pull request",
  decisions: "Decisões",
  recommended: "recomendada",
  chosenBy: (by) => `escolhida por ${by}`,
  answeredBy: (by, text) => `Respondida por ${by}: ${text}`,
  howToAnswer:
    "Responda com `/codeman decide 1 a` (várias de uma vez: `/codeman decide 1 a 2 b`) ou aceite todas as recomendações com `/codeman approve`. Para responder com as suas palavras, use `/codeman answer 1 <texto>`; para revisar o plano, use `/codeman replan <o que mudar>`. Só quem tem acesso de escrita ao repositório pode responder.",
  decisionsLink: (pending) =>
    pending === 0 ? "todas respondidas" : `${pending} aguardando resposta`,
  noDecisions: "O plano não tem decisões agora.",
  decisionsOmitted: (count) =>
    `${count} decisão(ões) não aparecem aqui, para caber no limite de tamanho de comentários do GitHub. O plano tem todas.`,
  panelCut:
    "Parte deste painel não aparece, para caber no limite de tamanho de comentários do GitHub. O comentário da última rodada tem os detalhes.",
  workflowsToReview: "Workflows para revisar",
  workflowsHelp:
    "O agente escreveu estes workflows. Eles estão guardados em `.codeman/workflows/` na branch da tarefa e não rodam. Um workflow roda com os segredos do repositório, então leia-os antes no pull request ou na branch. Para movê-los para `.github/workflows/`, comente `/codeman accept-workflows`.",
  oldDocs: "Documentação de terceiros para atualizar",
  oldDocsHelp: (days) =>
    `Estas páginas em \`docs/web/\` foram buscadas há mais de ${days} dias, ou não têm um \`updated_at\` válido. O Codeman não as atualiza sozinho. Para atualizar algumas, peça numa tarefa, por exemplo com \`/codeman fix Atualize docs/web/<terceiro>/\`: o agente de roteamento a envia para a etapa de pesquisa.`,
  daysOld: (days) => `${days} dias`,
  noDate: "sem `updated_at` válido",
  morePages: (count) => `E mais ${count}.`,
  spending: "Gastos",
  spent: ({ run, task, budget }) =>
    `Gasto: ${run ? `${run} nesta rodada, ` : ""}${task} de ${budget} da tarefa`,
  refusedHeading: "Não é uma tarefa",
  refused:
    "O Codeman trabalha somente em issues abertas por quem tem acesso de escrita ao repositório. O agente lê o título e o corpo da issue como a sua tarefa, e quem abriu a issue pode editá-los a qualquer momento. Para seguir, um mantenedor abre uma nova issue com este conteúdo, com as suas próprias palavras, e aplica a label `codeman`. Depois, remova a label `codeman` desta.",
  panelFooter: (model, runUrl, reportUrl) =>
    `<sub>${model ? `Modelo: \`${model}\` (troque com \`/codeman set model <id>\`) · ` : ""}[Última rodada](${runUrl})${reportUrl ? ` · [Último relatório](${reportUrl})` : ""}</sub>`,

  nextStepLabel: "Próximo passo",
  nextStep: (state) =>
    (
      ({
        new: "o Codeman tenta de novo numa próxima rodada.",
        planning: "o plano.",
        "awaiting-decision": "as suas decisões, no comentário de decisões da tarefa.",
        ready: "o agente de roteamento, que escolhe as etapas que rodam em seguida.",
        routing: "o agente de roteamento, que escolhe as etapas que rodam em seguida.",
        researching: "etapa de pesquisa.",
        designing: "etapa de design.",
        coding: "etapa de código.",
        testing: "etapa de testes.",
        reviewing: "etapa de revisão.",
        "in-progress": "a implementação.",
        "awaiting-workflow": "os workflows: aceite-os ou aguarde as execuções.",
        blocked: "um mantenedor: veja acima como continuar.",
        done: "a sua revisão do pull request.",
      }) as Record<string, string>
    )[state] ?? `a etapa com o rótulo \`codeman:${state}\`.`,
  report: "Relatório",
  problems: "Problemas",
  hooksHeading: "Comandos do repositório",
  hookResult: (phase, outcome, exitCode, seconds) =>
    `${phase === "before" ? "Antes" : "Depois"} do agente, ${
      outcome === "passed"
        ? "passou"
        : outcome === "timed-out"
          ? "atingiu o limite de tempo"
          : `falhou com código de saída ${exitCode ?? "nenhum"}`
    } em ${seconds} s`,
  costHeading: "Custo",
  runFooter: (model, spent, runUrl) =>
    `<sub>${[model ? `Modelo: \`${model}\`` : "", spent ?? "", `[Rodada](${runUrl})`].filter(Boolean).join(" · ")}</sub>`,

  tableHeader: [
    "Rodada",
    "Etapa",
    "Modelo",
    "Provedor",
    "Tempo",
    "Tokens de entrada",
    "Tokens de saída",
    "Contexto",
    "Tok/s",
    "Custo",
    "Limite da chave",
    "Orçamento da tarefa",
    "Mês (estimado)",
  ],
  provider: (provider) =>
    ({
      openrouter: "OpenRouter",
      "runpod-pod": "Runpod (pod)",
      "runpod-serverless": "Runpod (Serverless)",
      "salad-pod": "Salad (pod)",
    })[provider],
  spendNote: (provider) =>
    ({
      openrouter:
        "**OpenRouter**: o custo de uma rodada é o que a sua chave usou, exato, e as rodadas seguintes da tarefa o atualizam, qualquer que seja o seu provedor.",
      "runpod-pod":
        "**Runpod (pod)**: o custo de uma rodada é a sua parte do tempo do seu pod, ao preço dele: o processamento das suas requisições, a parte da sua tarefa do tempo em que o pod não processou nada, e a partida do pod que ela esperou; a tarefa conta também o tempo do pod entre rodadas, atualizado depois pela cobrança da Runpod.",
      "runpod-serverless":
        "**Runpod (Serverless)**: o custo de uma rodada é uma estimativa do tempo que a Runpod cobra pelos seus workers, que conta no mês assim que a rodada termina; o tempo em que um worker atendeu várias rodadas ao mesmo tempo, de qualquer repositório da organização, é dividido entre elas, e as rodadas seguintes o atualizam.",
      "salad-pod":
        "**Salad (pod)**: o custo de uma rodada é uma estimativa: a sua parte do tempo do seu pod, como na Runpod, ao preço que a Salad lista para a sua GPU e prioridade, desde que a Salad começou a cobrar o pod ou que a rodada entrou nele, senão desde a criação do pod, incluído então o download gratuito da sua imagem; a tarefa conta também o tempo do pod entre rodadas. A Salad não tem API de cobrança, então nada o atualiza.",
    })[provider],
  monthNote:
    "**Mês**: o que as rodadas do repositório contam neste mês no registro do Codeman antes da rodada, uma estimativa: o custo de cada rodada como acima, e o limite inteiro de cada rodada ainda aberta. O orçamento mensal da organização, quando ela tem um, conta as rodadas de todos os repositórios e a cobrança da Runpod por hora; as rodadas da Salad contam as suas estimativas, já que a Salad não tem cobrança a ler.",
  podTimeNote: (scope, time, duration) => {
    const usd = (amount: number) => `US$ ${number(3).format(amount)}`;
    const whose = scope === "task" ? "das rodadas da tarefa em pods" : "desta rodada";
    return `**Tempo de pod**: ${usd(time.processing)} ${whose} foram para o processamento de requisições, ${usd(time.idle)} para o tempo ocioso, em que o pod tinha rodadas abertas e não processava nenhuma requisição, dividido entre as tarefas que o ocupavam, e ${usd(time.start)} para a partida do pod. As suas requisições foram processadas por ${duration(time.processingMs)} e esperaram ${duration(time.waitingMs)} na fila do gateway, o que não custa nada.`;
  },
  teamPodTime: (time, duration) => {
    const usd = (amount: number) => `US$ ${number(3).format(amount)}`;
    return `Tempo de pod: ${usd(time.processing)} no processamento das suas requisições, por ${duration(time.processingMs)}; ${usd(time.idle)} ocioso; ${usd(time.start)} de partida. As suas requisições esperaram ${duration(time.waitingMs)} na fila do gateway.`;
  },
  earlierRuns: (runs) => `Rodadas anteriores (${runs})`,
  totalRow: (runs) => `Total (${runs} ${runs === 1 ? "rodada" : "rodadas"})`,
  runsWithoutRow: "Rodadas sem linha",

  fullPlan: "Plano completo",
  changes: "Mudanças",
  squashMessage: "Mensagem sugerida para o squash commit",
  pullRequestFooter: (spent, runUrl) =>
    `<sub>Aberto pelo Codeman${spent ? ` · Gasto: ${spent}` : ""} · [Última rodada](${runUrl})</sub>`,
  draftSummary:
    "O Codeman ainda está trabalhando neste pull request: os testes e a revisão vêm a seguir. Ele fica pronto para revisão quando os dois passarem.",
  readySummary: (code, test) =>
    `Código: ${code ?? "(sem relatório)"}\n\nTestes: ${test ?? "(sem relatório)"}`,
  reviewHeading: "Revisão do Codeman",
  reviewChanges: "Mudanças pedidas à etapa de código",
  run: "Rodada",

  startPlan: (revising) =>
    revising
      ? "O Codeman está revisando o plano, como pedido."
      : "O Codeman está lendo a issue e escrevendo um plano.",
  startStage: (stage) =>
    (
      ({
        web: "O Codeman está registrando a documentação de terceiros de que a tarefa depende.",
        design: "O Codeman está desenhando: fluxos e telas, se a tarefa precisar.",
        code: "O Codeman está escrevendo o código.",
        test: "O Codeman está testando o trabalho.",
        review: "O Codeman está revisando o trabalho.",
      }) as Record<string, string>
    )[stage] ?? `O Codeman está trabalhando na etapa ${stage}.`,
  instructionsFrom: (kind, file, base) => {
    const extending = base ? `, que estende ${base} do Codeman` : "";
    if (kind === "built-in") return `Instruções: ${file}, do próprio Codeman.`;
    if (kind === "repository") return `Instruções: ${file}, do repositório${extending}.`;
    return `Instruções: ${file}, das \`instructions\` do nó${extending}.`;
  },
  startRoute: "O agente de roteamento do Codeman está escolhendo as etapas que rodam em seguida.",
  startWithWorkflowResults: "O Codeman está continuando com os resultados dos workflows que pediu.",
  startWithChanges: "O Codeman está trabalhando nas mudanças pedidas.",
  startContinue: "O Codeman está continuando o trabalho, como pedido.",

  continueHint: "Comente `/codeman continue <orientação>` para tentar de novo.",
  stageBlockedHint:
    "Comente `/codeman continue <orientação>` para tentar de novo, ou `/codeman replan <o que mudar>` para revisar o plano, por exemplo para ampliar o escopo.",
  replanHint: "Comente `/codeman replan <o que mudar>` para tentar de novo.",
  removeLabelHint: "Remova a label `codeman:blocked` para tentar de novo.",

  waitingForTasks: (tasks, profile, ready, repositories, others = 0) =>
    `Aguardando ${tasks} tarefas prontas para o perfil \`${profile}\`; ${ready} ${ready === 1 ? "está" : "estão"}, em ${repositories} ${repositories === 1 ? "repositório" : "repositórios"}.${othersCannot(others)} O Codeman verifica de novo a cada rodada.`,
  waitingForInstances: (profile, instances, others = 0) =>
    `Aguardando ${profile === undefined ? "as configurações de nível superior" : `o perfil \`${profile}\``}: ${instances === 1 ? "sua instância está ocupada" : `suas ${instances} instâncias estão ocupadas`}, o máximo que o \`concurrency\` permite.${othersCannot(others)} O Codeman verifica de novo a cada rodada.`,
  waitingForRoom: (profile, until, others = 0) =>
    `Aguardando ${profile === undefined ? "as configurações de nível superior" : `o perfil \`${profile}\``}: seu provedor não tinha espaço para um pod, então o Codeman tenta de novo a partir de ${ptBR.dateTime(until)}.${othersCannot(others)} O Codeman verifica de novo a cada rodada.`,
  olderRecord:
    "O registro desta tarefa é de uma versão anterior do Codeman, que esta não lê. Comente `/codeman replan` para planejá-la de novo, ou remova o rótulo de estado para recomeçar.",
  pipelineInvalid: (errors) =>
    `O Codeman não consegue executar o pipeline deste repositório, \`codeman-task.yml\`. Corrija-o no branch padrão, e a próxima execução continua:\n\n${errors.map((error) => `- ${error.replace(/\s+/g, " ")}`).join("\n")}`,

  noSettingsForStage: (stage) =>
    `Nenhuma configuração se aplica à ${OF_STAGE(stage)}: nenhum perfil a atende com qualquer número de tarefas, e as configurações de nível superior não têm \`model\`. Inclua a etapa num perfil, ou um \`model\` no nível superior, em \`.codeman/settings.yml\` ou nas configurações da organização.`,
  noSettingsForTeam: (team, stage, count) =>
    `Nenhuma configuração se aplica ${stage === "merge" ? "ao agente de merge" : `ao membro da ${OF_STAGE(stage)}`} do time \`${team}\`, que roda ${count} etapas ao mesmo tempo com o agente de merge: em nenhum perfil \`stages\`, \`min-stages\` e \`max-stages\` valem para ele, e as configurações de nível superior não têm \`model\`. Inclua um perfil que o atenda, ou um \`model\` no nível superior, em \`.codeman/settings.yml\` ou nas configurações da organização.`,

  noKey:
    "O Codeman não conseguiu dar a esta rodada acesso ao modelo (uma chave do OpenRouter, ou uma GPU). Veja o log da rodada.",
  missingCredentials:
    "O Codeman não conseguiu dar a esta rodada acesso ao modelo: o workflow não passa o segredo de um provedor de que a rodada precisa, o dela ou um cuja cobrança conta no mês da organização.",
  taskBudgetSpent: (spent, budget, minimum) =>
    `A tarefa gastou ${spent} do orçamento de ${budget}, e uma rodada precisa de pelo menos ${minimum}. Um mantenedor pode aumentá-lo com \`/codeman set task-budget <usd>\` e depois comentar \`/codeman continue\`.`,
  monthlyBudgetReached: (used, budget, limit) =>
    `O orçamento mensal foi atingido: ${used} usados de ${budget}, e esta rodada pode usar até ${limit}.`,
  organizationBudgetReached: (used, budget, limit) =>
    `O orçamento mensal da organização foi atingido: ${used} usados de ${budget}, e esta rodada pode usar até ${limit}.`,
  concurrencyReached: (profile, instances) =>
    `${profile === undefined ? "As configurações de nível superior já rodam" : `O perfil \`${profile}\` já roda`} ${instances === 1 ? "sua única instância" : `${instances} instâncias`}, o máximo que o \`concurrency\` permite.`,
  profileUnavailable: (profile, minutes) =>
    `${profile === undefined ? "O provedor das configurações de nível superior não tem" : `O provedor do perfil \`${profile}\` não tem`} espaço para um pod agora, então o Codeman o deixa de lado por ${minutes} minutos: as próximas configurações que puderem atendem a tarefa, ou ela aguarda.`,
  tryLater: (reason) => `${reason} O Codeman tenta de novo numa próxima rodada.`,

  planUnfinished: "O agente não terminou o plano. Veja o log da rodada.",
  noResult: "O agente não produziu resultado. Veja o log da rodada.",
  couldNotUse: "O Codeman não conseguiu usar o resultado do agente.",
  ignoredChange: (path) => `Mudança em ${path} ignorada.`,
  cutText: (field, length, max) =>
    `${field} tinha ${length} caracteres, além do limite; o Codeman o cortou para ${max}.`,
  droppedChange: (path, reason) => {
    const why = {
      "invalid-path": "não é um caminho válido no repositório",
      "codeman-settings": "são as configurações do próprio Codeman",
      "setup-action": "é a ação de preparação do repositório, que só um mantenedor muda",
      protected: "protegido pelo .codemanignore",
      "not-a-file": "não é um arquivo comum",
      "too-large": `maior que ${reason.kind === "too-large" ? number(0).format(reason.max) : 0} bytes`,
      "workflow-deletion": "apagar um workflow fica a cargo de um mantenedor",
      "web-stage-only": "a etapa de pesquisa só muda docs/web/",
      "web-docs": "só a etapa de pesquisa muda docs/web/",
      "stage-only": `as instruções da ${"stage" in reason ? OF_STAGE(reason.stage) : "etapa"} não o permitem`,
      "stage-changes-nothing": `as mudanças da ${"stage" in reason ? OF_STAGE(reason.stage) : "etapa"} são descartadas`,
      "invalid-web-page": reason.kind === "invalid-web-page" ? reason.problem : "",
    }[reason.kind];
    return `Mudança em ${path} descartada: ${why}.`;
  },
  missingAttachment: (name, url, problem) => {
    const bytes = (max: number) => `${number(0).format(max)} bytes`;
    const detail = (text?: string) => (text ? ` (${text})` : "");
    const why = (() => {
      switch (problem.kind) {
        case "too-many":
          return `não foi baixado: uma rodada baixa no máximo ${problem.max} anexos (\`max-attachments\`)`;
        case "too-large":
          return `não foi baixado: é maior que ${bytes(problem.max)} (\`max-attachment-bytes\`)`;
        case "over-total":
          return `não foi baixado: os anexos da rodada juntos passariam de ${bytes(problem.max)} (\`max-attachment-total-bytes\`)`;
        case "refused":
          return `não foi baixado: a plataforma recusou o download${detail(problem.detail)}`;
        case "failed":
          return `não pôde ser baixado${detail(problem.detail)}`;
        case "timed-out":
          return "não foi baixado: o tempo para os anexos acabou";
        case "not-extracted":
          return problem.reason === "invalid"
            ? `foi baixado, mas não extraído: ${problem.detail ?? "não é um arquivo compactado válido"}`
            : `foi baixado, mas não extraído: o conteúdo passaria de \`${problem.reason === "too-large" ? "max-extracted-bytes" : "max-extracted-files"}\``;
        case "partly-extracted":
          return `foi extraído, mas ${problem.skipped} das suas entradas foram ignoradas: links, arquivos especiais ou caminhos inseguros`;
      }
    })();
    return `O anexo ${name} (${url}) ${why}.`;
  },
  refusedAttachments: (reference, docs) =>
    `A plataforma não deixa workflows baixarem os arquivos anexados a issues e comentários de um repositório privado, seja qual for o token (veja ${reference}). Para dar um desses arquivos ao agente, envie-o para um release publicado do repositório e coloque na issue o link do asset, ou do release: ${docs}`,
  missingTools: (stage, missing) => {
    const kinds = listed(
      missing.kinds.map((kind) => `\`${kind}\``),
      "e",
    );
    const profiles = missing.profiles ?? [];
    const why = {
      unserved: `nenhum perfil de gerador do tipo ${kinds} a atende (adicione um cujo \`stages\` cite ${stage})`,
      pod: `${profiles.length > 1 ? "os pods dos seus perfis" : "o pod do seu perfil"} ${profiles.map((profile) => `\`${profile}\``).join(", ")} não ${profiles.length > 1 ? "puderam" : "pôde"} abrir nesta execução`,
      start: "as ferramentas dos geradores não puderam iniciá-las",
    }[missing.reason];
    return `A ${OF_STAGE(stage)} rodou sem suas ferramentas de geração do tipo ${kinds}: ${why}. O agente fez os arquivos por outros meios, ou relatou o que não conseguiu fazer.`;
  },
  outOfTime: "O tempo do agente acabou. O trabalho feito até aqui foi commitado.",
  outOfTimeWrappedUp:
    "O tempo do agente acabou. Uma rodada de fechamento deixou o trabalho consistente, e ele foi commitado.",
  outOfBudget: "O orçamento da rodada acabou. O trabalho feito até aqui foi commitado.",
  outOfBudgetWrappedUp:
    "O orçamento da rodada estava no fim. Uma rodada de fechamento deixou o trabalho consistente, e ele foi commitado.",
  partial: "O trabalho feito até aqui foi commitado na branch da tarefa.",
  reviewPartial:
    "A revisão não terminou. O que ela verificou está abaixo, e a próxima rodada de revisão parte daí.",
  maxRuns: (stage, runs, max) =>
    `A ${OF_STAGE(stage)} rodou ${runs} vezes seguidas sem terminar (\`max-runs\` é ${max}). Comente \`/codeman continue <orientação>\` para permitir mais ${max} rodadas.`,
  stageNeedsMaintainer: (stage) => `A ${OF_STAGE(stage)} precisa de um mantenedor.`,
  teamMember: (stage) => `O membro ${stage}`,
  teamMergeAgent: "O agente de integração",
  teamNoReport: "Sem relatório.",
  teamNoSeat: "Nenhuma vaga o atendeu nesta execução: uma execução posterior o retoma.",
  teamNoKey: "Ele não recebeu chave nesta execução: uma execução posterior o retoma.",
  teamUnintegrated:
    "Seu commit não pôde ser integrado a tempo: uma execução posterior refaz o trabalho.",
  teamPartial:
    "O trabalho até aqui está no branch da tarefa. Uma execução posterior retoma os membros que não terminaram.",
  agentReports: (reason) => `O agente relata: ${reason}`,
  missingWorkflows: (paths) => `O agente aguarda workflows que não estão na branch: ${paths}.`,
  branchMoved:
    "A branch da tarefa mudou durante a rodada. O Codeman manteve os novos commits e não commitou nenhuma mudança desta rodada; a próxima rodada da etapa parte dos novos commits.",
  branchMovedReason: (reason) =>
    reason.kind === "conflict"
      ? `Os novos commits mudam caminhos que esta rodada também mudou: ${reason.paths.join(", ")}.`
      : reason.kind === "moved-again"
        ? "A branch da tarefa mudou de novo enquanto o Codeman commitava as mudanças desta rodada sobre os novos commits."
        : "O Codeman não conseguiu comparar os novos commits com as mudanças desta rodada: a branch foi reescrita, ou eles mudam arquivos demais.",
  awaitingWorkflows: (stage, paths, reason) =>
    `A ${OF_STAGE(stage)} precisa que ${paths} rode: ${reason} O Codeman continua quando essas execuções terminarem na branch da tarefa. \`/codeman continue <orientação>\` continua sem elas.`,
  deferredWorkflows: (stage, paths, reason, next) =>
    `A ${OF_STAGE(stage)} precisa que ${paths} rode: ${reason} Os workflows estão guardados e aguardam um mantenedor, então a tarefa segue ${next ? `para a ${OF_STAGE(next)} enquanto isso, até o fim da sua rota` : "até o fim da sua rota enquanto isso"}. Quando forem aceitos e as execuções terminarem, a ${OF_STAGE(stage)} continua com os resultados.`,
  acceptAfterReview: (paths) =>
    `A revisão passou. A tarefa aguarda que os workflows guardados sejam aceitos: ${paths}. Leia-os, junto com o relatório da revisão no pull request, e comente \`/codeman accept-workflows\`. O pull request continua em rascunho até lá, porque, mergeados agora, eles nunca rodariam.`,
  stageDecisions: (stage, count) =>
    `A ${OF_STAGE(stage)} precisa de ${count} decisão(ões) dos mantenedores.`,
  reviewRounds: (rounds, max) =>
    `A revisão pediu mudanças ${rounds} vezes seguidas (\`max-runs\` é ${max}). Comente \`/codeman continue <orientação>\` para permitir mais ${max} rodadas.`,
  skipped: (reason) => `Pulada: ${reason}`,
  routeChosen: (stages) => `O agente de roteamento escolheu estas etapas, nesta ordem: ${stages}.`,
  routeLabel: "Rota",
  leftOutLabel: "Deixadas de fora",
  routeBlocked: (unfinished) =>
    `O Codeman não conseguiu usar o resultado do agente de roteamento, então a tarefa está bloqueada: nenhuma etapa roda sem um roteamento válido.${unfinished ? " O agente não terminou: o log da rodada diz por quê, e, se o tempo acabou, aumente o `agent-minutes` nas configurações ou no perfil que atendem o roteamento." : ""} Comente \`/codeman continue <orientação>\` para rotear de novo: o agente de roteamento lê a sua orientação. Se o próprio plano precisar mudar, comente \`/codeman replan <o que mudar>\`.`,
  workDone:
    "O trabalho está feito e revisado. Revise o pull request. Para pedir mudanças, envie uma revisão pedindo-as ou comente `/codeman fix <o que mudar>` no pull request.",

  accepted: (by, paths) =>
    `${by} aceitou ${paths}, agora em \`.github/workflows/\` na branch da tarefa.`,
  acceptWaits: "O Codeman continua quando essas execuções terminarem.",
  acceptResumes: (stage) => `A ${OF_STAGE(stage)} continua.`,
  nothingStaged: "Não há workflows guardados para aceitar.",
  stagedChanged: "Os workflows guardados mudaram depois de terem sido aceitos.",
  stagedChangedDetail: (paths) =>
    `Mudaram desde que o Codeman os listou: ${paths}. Leia-os de novo e comente \`/codeman accept-workflows\` outra vez.`,
  stagedUnrecorded:
    "O Codeman não tem registro dos workflows guardados que listou, pois o registro desta tarefa é de uma versão anterior, então não sabe se mudaram. Ele os lista agora: leia-os de novo e comente `/codeman accept-workflows` outra vez.",

  allAnswered:
    "Todas as decisões foram respondidas. O Codeman implementa o plano na próxima rodada.",
  stillPending: (count) => `${count} decisão(ões) ainda precisam de resposta.`,
  commandProblem: (problem) => {
    switch (problem.kind) {
      case "takes-no-arguments":
        return `\`${problem.command}\` não recebe argumentos.`;
      case "unknown-command":
        return "Comando desconhecido. Use `decide`, `approve`, `answer`, `replan`, `fix`, `continue`, `accept-workflows`, `set` ou `model`.";
      case "not-in-description":
        return "Na descrição da issue, só `set` e `model` funcionam. Escreva os outros comandos em um comentário.";
      case "answer-needs-number":
        return "`answer` precisa do número de uma decisão, como em `answer 2 <texto>`.";
      case "answer-needs-text":
        return "`answer` precisa de um texto depois do número da decisão.";
      case "decide-needs-answers":
        return "`decide` precisa de respostas como `1 a` ou `1=a`.";
      case "not-an-answer":
        return `\`${problem.arg}\` não é uma resposta como \`1 a\` ou \`1=a\`.`;
      case "set-which":
        return `\`set\` muda, nesta tarefa, uma destas configurações: ${problem.names.map((name) => `\`${name}\``).join(", ")}.`;
      case "set-one-value":
        return `\`set ${problem.name}\` precisa de um valor.`;
      case "set-in-files":
        return `\`${problem.name}\` só é definida nos arquivos de configuração, \`.codeman/settings.yml\` ou a CODEMAN_SETTINGS da organização, e não por uma tarefa: ela decide em que máquinas o código do repositório roda.`;
      case "renamed-setting":
        return `\`${problem.name}\` agora se chama \`${problem.now}\`: escreva \`set ${problem.now}\`.`;
      case "invalid-setting":
        return {
          model: `\`${problem.name}\` precisa ser o ID de um modelo, como \`provedor/modelo\` no OpenRouter ou \`qwen3-coder:30b\` no Ollama.`,
          language: `\`${problem.name}\` precisa ser \`auto\` ou a tag de um idioma, como \`pt-BR\`.`,
          number: `\`${problem.name}\` precisa ser um número positivo.`,
          integer: `\`${problem.name}\` precisa ser um número inteiro positivo.`,
          choice: `\`${problem.name}\` precisa ser um destes valores: ${(problem.values ?? []).map((value) => `\`${value}\``).join(", ")}.`,
          gpu: `\`${problem.name}\` precisa ser um tipo de GPU, como \`NVIDIA RTX A6000\`.`,
          endpoint: `\`${problem.name}\` precisa ser o ID de um endpoint, com letras e dígitos, ou a URL dele em \`https://api.runpod.ai\`.`,
          list: `\`${problem.name}\` precisa listar alguns de ${(problem.values ?? []).map((value) => `\`${value}\``).join(", ")}, cada um uma vez.`,
        }[problem.type];
      case "settings-rejected":
        return `As configurações da tarefa não foram aplicadas: ${problem.error}`;
      case "text-too-long":
        return `O texto pode ter no máximo ${problem.max} caracteres.`;
      case "no-decision":
        return `A decisão ${problem.id} não existe.`;
      case "no-option":
        return `A decisão ${problem.id} não tem a opção \`${problem.option}\`.`;
      case "awaits-decisions":
        return `\`${problem.command}\` só vale depois que todas as decisões tiverem resposta, por isso não foi aplicado. Comente-o de novo nessa hora.`;
    }
  },
};

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The sentence about the other settings that could serve a waiting task; empty when none. */
function othersCannot(others: number): string {
  if (others <= 0) return "";
  return others === 1
    ? " A outra configuração que poderia atendê-la também não pode agora."
    : ` As outras ${others} configurações que poderiam atendê-la também não podem agora.`;
}
