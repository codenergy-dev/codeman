import 'sentences.dart';

/// What the app itself says, in each of its languages. What the core and the CLI also say is in
/// `src/operator/sentences.json`.
abstract final class Say {
  static const english = Words('English', 'English');
  static const portuguese = Words('Português (Brasil)', 'Português (Brasil)');

  // The side menu.
  static const menu = Words('Main menu', 'Menu principal');
  static const developmentBuild = Words(
    'Development build',
    'Versão de desenvolvimento',
  );
  static const integrations = Words('Integrations', 'Integrações');
  static const vault = Words('Vault', 'Cofre');
  static const log = Words('Log', 'Registro');
  static const cli = Words('CLI', 'CLI');
  static const appearance = Words('Appearance', 'Aparência');
  static const notBuilt = Words(
    'This screen is not built yet.',
    'Esta tela ainda não foi feita.',
  );
  static const notBuiltWhy = Words(
    'Only a development build lists it. A release has only the screens that work.',
    'Só uma versão de desenvolvimento a mostra. Uma versão publicada tem apenas as telas que funcionam.',
  );

  // The state of the vault.
  static const starting = Words('Starting…', 'Iniciando…');
  static const noVault = Words('No vault yet', 'Sem cofre ainda');
  static const vaultLocked = Words('Vault locked', 'Cofre trancado');
  static const vaultUnlocked = Words('Vault unlocked', 'Cofre aberto');
  static const vaultUnusable = Words(
    'The vault cannot be used',
    'O cofre não pode ser usado',
  );
  static const notWorking = Words(
    'Codeman does not work',
    'O Codeman não conseguiu iniciar',
  );

  /// `{time}` is the hour, such as 14:32.
  static const until = Words('Until {time}', 'Até {time}');
  static const vaultUnlockedUntil = Words(
    'Vault unlocked until {time}',
    'Cofre aberto até {time}',
  );
  static const lock = Words('Lock', 'Trancar');
  static const lockTheVault = Words('Lock the vault', 'Trancar o cofre');
  static const didNotLock = Words(
    'It did not lock. Quit the app, which locks the vault.',
    'Ele não trancou. Encerre o aplicativo, o que tranca o cofre.',
  );
  static const detail = Words('Detail', 'Detalhe, em inglês');

  // The bar at the top of a page.
  static const back = Words('Back', 'Voltar');

  /// `{number}` is this page, and `{all}` how many the flow has.
  static const step = Words(
    'Step {number} of {all}',
    'Etapa {number} de {all}',
  );

  // The Vault screen.
  static const whatItIs = Words(
    "The vault holds the services' credentials, encrypted, on this Mac. This app and the CLI ask for operations, and never get a credential back.",
    'O cofre guarda as credenciais dos serviços, cifradas, neste Mac. Este aplicativo e o CLI pedem operações, e nunca recebem uma credencial de volta.',
  );
  static const missingTitle = Words(
    'There is no vault yet',
    'Ainda não há um cofre',
  );
  static const missingAbout = Words(
    'Create one to connect the services. It is only on this Mac.',
    'Crie um para conectar os serviços. Ele fica só neste Mac.',
  );
  static const create = Words('Create the vault…', 'Criar o cofre…');
  static const createTitle = Words('Create the vault', 'Criar o cofre');
  static const createAbout = Words(
    "This makes a vault on this Mac, for the services' credentials. Choose the password that opens it. The app never shows a credential again, not even to you.",
    'Isto cria um cofre neste Mac, para as credenciais dos serviços. Escolha a senha que o abre. O aplicativo nunca mostra uma credencial de novo, nem para você.',
  );
  static const newPassword = Words('New password', 'Nova senha');
  static const sameAgain = Words(
    'The same password again',
    'A mesma senha de novo',
  );

  /// `{length}` is how many characters were typed.
  static const lengthOf = Words(
    '{length} of the 15 recommended characters',
    '{length} dos 15 caracteres recomendados',
  );
  static const lengthEnough = Words(
    '{length} characters: 15 or more, as recommended',
    '{length} caracteres: 15 ou mais, como recomendado',
  );
  static const notTheSame = Words(
    'The two passwords are not the same.',
    'As duas senhas não são iguais.',
  );
  static const keepShort = Words('Keep this password', 'Usar esta senha');
  static const chooseAnother = Words('Choose another', 'Escolher outra');
  static const creating = Words('Creating…', 'Criando…');
  static const created = Words(
    'The vault is created, and it is locked. Unlock it to use it.',
    'O cofre foi criado, e está trancado. Abra-o para usar.',
  );
  static const lockedTitle = Words(
    'The vault is locked',
    'O cofre está trancado',
  );
  static const lockedAbout = Words(
    'While it is locked, nothing on this Mac can use the credentials in it. Codeman never asks for your password by itself: only after you press a button here.',
    'Enquanto ele está trancado, nada neste Mac usa as credenciais guardadas. O Codeman nunca pede a sua senha sozinho: só depois que você aperta um botão aqui.',
  );
  static const unlock = Words('Unlock', 'Abrir');
  static const unlockedTitle = Words(
    'The vault is unlocked until {time}',
    'O cofre está aberto até {time}',
  );
  static const unlockedTitleWithoutTime = Words(
    'The vault is unlocked',
    'O cofre está aberto',
  );
  static const unlockedAbout = Words(
    'Until then, every program of your user can make safe reads, such as how each service is. It locks 15 minutes after your last confirmation, when the Mac sleeps, or when you quit the app.',
    'Até lá, todo programa do seu usuário pode fazer leituras seguras, como ver o estado de cada serviço. Ele tranca 15 minutos depois da sua última confirmação, quando o Mac dorme ou quando você encerra o aplicativo.',
  );
  static const changeTitle = Words('Change the password', 'Trocar a senha');
  static const changeAbout = Words(
    'You choose the new one, and confirm it with the current one.',
    'Você escolhe a nova, e confirma com a atual.',
  );
  static const change = Words('Change password…', 'Trocar senha…');
  static const changePageTitle = Words(
    "The vault's new password",
    'Nova senha do cofre',
  );
  static const changePageAbout = Words(
    "This changes the password of this Mac's vault. Nothing changes until you confirm with the current one, in the next step.",
    'Isto troca a senha do cofre deste Mac. Nada muda até você confirmar com a atual, na próxima etapa.',
  );
  static const goOn = Words('Continue', 'Continuar');
  static const changed = Words(
    'The vault has a new password. Old copies of its file, such as backups, still open with the old one. If someone may know it, also revoke the credentials at their services.',
    'O cofre tem uma senha nova. Cópias antigas do arquivo, como backups, ainda abrem com a antiga. Se alguém pode conhecê-la, revogue também as credenciais nos serviços.',
  );
  static const older = Words(
    "Codeman's log knows a later version of this vault, so its file may come from a backup. If you did not restore one, check what is connected.",
    'O registro do Codeman conhece uma versão mais nova deste cofre, então o arquivo pode ter vindo de um backup. Se você não restaurou um, confira o que está conectado.',
  );

  // Starting again.
  static const resetTitle = Words(
    'Did you forget the password?',
    'Esqueceu a senha?',
  );
  static const resetAbout = Words(
    'Nobody can recover it. You can set this vault aside, make a new one, and connect the services again. Nothing in them is lost.',
    'Ninguém consegue recuperá-la. Você pode guardar este cofre à parte, criar um novo e conectar os serviços de novo. Nada neles se perde.',
  );
  static const resetDamagedTitle = Words('Start again', 'Começar de novo');
  static const resetDamagedAbout = Words(
    'You can set this file aside, make a new vault, and connect the services again. Nothing in them is lost.',
    'Você pode guardar este arquivo à parte, criar um cofre novo e conectar os serviços de novo. Nada neles se perde.',
  );
  static const reset = Words(
    'Set the vault aside…',
    'Começar com outro cofre…',
  );
  static const resetConfirm = Words(
    'Set the vault aside, and start again',
    'Começar com outro cofre',
  );
  static const resetPageAbout = Words(
    'The app stops using the vault that is on this Mac. You then create another one here, and connect the services again.',
    'O aplicativo deixa de usar o cofre que está neste Mac. Depois você cria outro aqui, e conecta os serviços de novo.',
  );
  static const resetNotes = [
    Words(
      "The vault's file gets another name. It is not deleted, and still opens with its password.",
      'O arquivo do cofre ganha outro nome. Ele não é apagado, e ainda abre com a senha dele.',
    ),
    Words(
      'It still holds the old credentials, so you then revoke them at their services.',
      'Ele ainda guarda as credenciais antigas, então depois você as revoga nos serviços.',
    ),
  ];
  static const resetWord = Words('reset', 'recomeçar');

  /// `{word}` is [resetWord].
  static const typeWord = Words(
    'Type {word} to go on',
    'Digite {word} para continuar',
  );
  static const setAside = Words('Set it aside', 'Guardar à parte');

  /// `{path}` is the file.
  static const wasSetAside = Words(
    'The old vault is now this file. It still holds the old credentials: revoke them at their services, then delete it.',
    'O cofre antigo agora é este arquivo. Ele ainda guarda as credenciais antigas: revogue-as nos serviços e depois apague-o.',
  );
  static const dismiss = Words('Got it', 'Entendi');

  // A confirmation.
  static const password = Words('Vault password', 'Senha do cofre');
  static const currentPassword = Words(
    'Current vault password',
    'Senha atual do cofre',
  );
  static const confirm = Words('Confirm', 'Confirmar');
  static const checking = Words('Checking…', 'Conferindo…');
  static const cancel = Words('Cancel', 'Cancelar');

  /// `{seconds}` is what is left.
  static const waitFor = Words(
    'Try again in {seconds} s',
    'Tente de novo em {seconds} s',
  );
  static const askAgain = Words('Ask again', 'Pedir de novo');
  static const requestGone = Words(
    'More than 2 minutes passed, so this request is gone.',
    'Passaram mais de 2 minutos, e este pedido não vale mais.',
  );
  static const unknownProblem = Words('It did not work.', 'Não funcionou.');

  // The Integrations screen.
  static const checkAbout = Words(
    'Codeman asks each service how it is set up, and says what to fix. It only reads. Many repositories take some minutes.',
    'O Codeman pergunta a cada serviço como ele está configurado, e diz o que consertar. Ele só lê. Muitos repositórios levam alguns minutos.',
  );
  static const notCheckedTitle = Words(
    'Is everything right?',
    'Está tudo certo?',
  );
  static const check = Words('Check now', 'Verificar agora');
  static const checkAgain = Words('Check again', 'Verificar de novo');
  static const checkingTitle = Words('Checking…', 'Verificando…');
  static const checkingStart = Words(
    'Asking the services',
    'Perguntando aos serviços',
  );
  static const checkingRepository = Words(
    '{organization}: repository {number} of {all}',
    '{organization}: repositório {number} de {all}',
  );
  static const checkingSlow = Words(
    'It goes slowly to stay within what the services allow. You can use the other screens meanwhile.',
    'Ele vai devagar para respeitar os limites dos serviços. Você pode usar as outras telas enquanto isso.',
  );
  static const stop = Words('Stop', 'Parar');

  /// `{time}` is the hour, such as 14:32.
  static const checkedAt = Words('Checked at {time}', 'Verificado às {time}');

  /// For a check of another day. `{date}` is such as Wed, Dec 30.
  static const checkedOn = Words(
    'Checked on {date} at {time}',
    'Verificado em {date}, às {time}',
  );
  static const readBefore = Words(
    'The vault is locked. This is what was read then.',
    'O cofre está trancado. Isto é o que foi lido naquela hora.',
  );
  static const lockedMeanwhile = Words(
    'The vault locked before the check ended.',
    'O cofre trancou antes de a verificação terminar.',
  );
  static const earlierBelow = Words(
    'Below is the earlier result.',
    'Abaixo está o resultado anterior.',
  );
  static const checkFailed = Words(
    'The check did not end',
    'A verificação não terminou',
  );
  static const tryAgain = Words('Try again', 'Tentar de novo');
  static const missingForCheck = Words(
    'Create one first, in the Vault screen. Then the services connect to it, and this screen shows how they are.',
    'Crie um primeiro, na tela Cofre. Depois os serviços se conectam a ele, e esta tela mostra como eles estão.',
  );
  static const lockedForCheck = Words(
    'Unlock it to check how everything is set up. While it is locked, nothing can use the credentials in it.',
    'Abra-o para verificar como tudo está configurado. Enquanto ele está trancado, nada usa as credenciais guardadas.',
  );
  static const unusableForCheck = Words(
    'The Vault screen says why, and what to do.',
    'A tela Cofre diz por quê, e o que fazer.',
  );
  static const goToVault = Words('Go to the vault', 'Ir para o cofre');
  static const nothingConnected = Words(
    'Nothing is connected yet',
    'Nada está conectado ainda',
  );
  static const nothingConnectedAbout = Words(
    'This vault has no credential of any service, so there is nothing to check. This version of the app cannot connect them yet.',
    'Este cofre não tem a credencial de nenhum serviço, então não há o que verificar. Esta versão do aplicativo ainda não os conecta.',
  );
  static const noProblem = Words('No problem found', 'Nenhum problema');
  static const oneToFix = Words('1 thing to fix', '1 coisa para consertar');
  static const manyToFix = Words(
    '{count} things to fix',
    '{count} coisas para consertar',
  );
  static const startHere = Words('Start here', 'Comece por aqui');
  static const deservesALook = Words(
    'It works, but deserves a look',
    'Funciona, mas merece atenção',
  );
  static const howToFix = Words('See how to fix it', 'Ver como consertar');
  static const showAs = Words('Show as', 'Mostrar como');
  static const diagram = Words('Diagram', 'Diagrama');
  static const list = Words('List', 'Lista');
  static const highlight = Words('Highlight', 'Destacar');
  static const lensProblems = Words('Problems', 'Problemas');
  static const lensRun = Words("A run's path", 'Caminho de uma execução');
  static const lensCredentials = Words('Credentials', 'Credenciais');
  static const everyRepository = Words(
    'Show every repository',
    'Mostrar cada repositório',
  );
  static const fewerRepositories = Words(
    'Group the repositories',
    'Agrupar os repositórios',
  );

  // How a unit is.
  static const good = Words('Good', 'Certo');
  static const problem = Words('Problem', 'Problema');
  static const warning = Words('Warning', 'Aviso');
  static const oneProblem = Words('1 problem', '1 problema');
  static const manyProblems = Words('{count} problems', '{count} problemas');
  static const oneWarning = Words('1 warning', '1 aviso');
  static const manyWarnings = Words('{count} warnings', '{count} avisos');
  static const untold = Words(
    '{count} without an answer',
    '{count} sem resposta',
  );
  static const cannotTell = Words('Cannot tell', 'Sem resposta');
  static const waits = Words('Own files are right', 'Arquivos certos');
  static const notConnected = Words('Not connected', 'Não conectado');
  static const notConnectedNames = Words(
    'Not connected: {names}',
    'Não conectado: {names}',
  );
  static const nothingToCheck = Words('Nothing to check', 'Nada a verificar');

  /// `{number}` is its place in the path of a run.
  static const stepOf = Words('Step {number}', 'Etapa {number}');

  // The units.
  static const repositories = Words('Repositories', 'Repositórios');
  static const aboutRepository = Words(
    'The workflow files and the settings in this repository, from which Codeman runs.',
    'Os arquivos de workflow e as configurações deste repositório, com que o Codeman executa.',
  );
  static const codemansApp = Words("Codeman's App", 'App do Codeman');
  static const aboutApp = Words(
    'The GitHub App that Codeman uses to comment, to open pull requests and to start runs.',
    'O GitHub App que o Codeman usa para comentar, abrir pull requests e iniciar execuções.',
  );
  static const credentials = Words(
    'Secrets and variables',
    'Segredos e variáveis',
  );
  static const aboutCredentials = Words(
    'What GitHub gives to each run: the keys, and where to find the backend.',
    'O que o GitHub entrega a cada execução: as chaves, e onde fica o backend.',
  );
  static const settings = Words(
    'Organization settings',
    'Configurações da organização',
  );
  static const aboutSettings = Words(
    'What the organization chooses for all its repositories, in the variable CODEMAN_SETTINGS.',
    'O que a organização escolhe para todos os seus repositórios, na variável CODEMAN_SETTINGS.',
  );
  static const pool = Words('Pool of organizations', 'Grupo de organizações');
  static const aboutPool = Words(
    'Organizations that run their tasks together, so their setups must match.',
    'Organizações que executam as tarefas juntas, então as configurações precisam combinar.',
  );
  static const reach = Words("Operator's access", 'Acesso do operador');
  static const aboutReach = Words(
    'What this Mac sees of GitHub, with the sign-in that is in the vault. No run depends on it.',
    'O que este Mac vê do GitHub, com o acesso que está no cofre. Nenhuma execução depende dele.',
  );
  static const identity = Words('Identity provider', 'Provedor de identidade');
  static const aboutIdentity = Words(
    "Where Google decides which of GitHub's jobs may enter.",
    'Onde o Google decide quais jobs do GitHub podem entrar.',
  );
  static const serviceAccount = Words('Service account', 'Conta de serviço');
  static const aboutServiceAccount = Words(
    'The account of Google Cloud that a job uses, once it may enter.',
    'A conta do Google Cloud que um job usa, depois que pode entrar.',
  );
  static const database = Words('Firestore', 'Firestore');
  static const aboutDatabase = Words(
    'The database where Codeman keeps its records.',
    'O banco de dados onde o Codeman guarda os registros dele.',
  );
  static const keys = Words("Operator's keys", 'Chaves do operador');
  static const aboutKeys = Words(
    'The keys with which vaults like this one read the project. No run depends on them.',
    'As chaves com que cofres como este leem o projeto. Nenhuma execução depende delas.',
  );
  static const account = Words('Account', 'Conta');
  static const aboutAccount = Words(
    "The account that pays for the models. The check uses the operator's own key, and cannot see the one of the runs.",
    'A conta que paga pelos modelos. A verificação usa a chave do próprio operador, e não vê a das execuções.',
  );
  static const connection = Words('Connection', 'Conexão');
  static const aboutConnection = Words(
    'This vault has no credential of this service, so nothing of it was checked.',
    'Este cofre não tem a credencial deste serviço, então nada dele foi verificado.',
  );

  // Groups of repositories. `{count}` is how many.
  static const flagged = Words(
    '{count} repositories that need something',
    '{count} repositórios que precisam de algo',
  );
  static const moreFlagged = Words(
    '{count} more that need something',
    'Mais {count} que precisam de algo',
  );
  static const aboutFlagged = Words(
    'Their workflow files or their settings need something.',
    'Os arquivos de workflow ou as configurações deles precisam de algo.',
  );
  static const waiting = Words(
    '{count} waiting for another fix',
    '{count} à espera de outro conserto',
  );
  static const aboutWaiting = Words(
    'Their own files and settings are right, but they need something shared that is not. Fix that, and they are ready.',
    'Os arquivos e as configurações deles estão certos, mas eles precisam de algo compartilhado que não está. Conserte isso, e eles ficam prontos.',
  );
  static const unsure = Words(
    '{count} without an answer',
    '{count} sem resposta',
  );
  static const aboutUnsure = Words(
    'Something in their files or settings could not be told.',
    'Não foi possível saber algo dos arquivos ou das configurações deles.',
  );
  static const fine = Words('{count} up to date', '{count} em dia');
  static const aboutFine = Words(
    'Their workflow files and their settings are right.',
    'Os arquivos de workflow e as configurações deles estão certos.',
  );
  static const without = Words(
    '{count} without Codeman',
    '{count} sem o Codeman',
  );
  static const aboutWithout = Words(
    "They have none of Codeman's files, which is no problem.",
    'Eles não têm nenhum arquivo do Codeman, o que não é um problema.',
  );
  static const unread = Words('{count} not read', '{count} sem leitura');
  static const aboutUnread = Words(
    'The check could not read them, or reached its limit of 10 minutes or 100 repositories. For one organization, use a terminal: codeman doctor --organization <name>',
    'A verificação não conseguiu lê-los, ou chegou ao limite de 10 minutos ou 100 repositórios. Para uma organização só, use um terminal: codeman doctor --organization <nome>',
  );

  // The page of a unit.
  static const whatNobodySees = Words(
    'A secret that exists may still be wrong: nobody can read one. A manual run proves the whole setup, and changes nothing.',
    'Um segredo que existe ainda pode estar errado: ninguém consegue ler um. Uma execução manual prova a configuração inteira, e não muda nada.',
  );
  static const where = Words('Where', 'Onde');
  static const whatItCauses = Words('What it causes', 'O que isso causa');
  static const fix = Words('How to fix it', 'Como consertar');
  static const copyAddress = Words('Copy the address', 'Copiar o endereço');
  static const copyCommand = Words('Copy the command', 'Copiar o comando');
  static const copied = Words('Copied', 'Copiado');
  static const command = Words(
    'The command, for Cloud Shell',
    'O comando, para o Cloud Shell',
  );
  static const script = Words(
    'Read its script first',
    'Leia o script dele antes',
  );
  static const whatIsGood = Words('What is good', 'O que está certo');
  static const dependsOn = Words('It depends on', 'Depende de');
  static const neededBy = Words('What depends on it', 'O que depende disto');
  static const whichOnes = Words('Which ones', 'Quais são');

  /// `{names}` are the first ones, and `{count}` how many more there are.
  static const andMore = Words(
    '{names} and {count} more',
    '{names} e mais {count}',
  );
  static const notNamed = Words('one that is not named', 'um sem nome');

  // The Appearance screen.
  static const colors = Words('Colors', 'Cores');
  static const mode = Words('Light or dark', 'Claro ou escuro');
  static const followSystem = Words('Follow the system', 'Seguir o sistema');
  static const light = Words('Light', 'Claro');
  static const dark = Words('Dark', 'Escuro');
  static const language = Words('Language', 'Idioma');
  static const textSize = Words('Text size', 'Tamanho do texto');
  static const sampleGood = Words('Good', 'Certo');
  static const sampleProblem = Words('Problem', 'Problema');
  static const keptHere = Words(
    'Problems always have an icon and words, in every theme. The choice stays on this Mac.',
    'Problemas sempre têm ícone e texto, em qualquer tema. A escolha fica neste Mac.',
  );
}

extension Filled on Words {
  /// The text with a value in the place of `{name}`.
  Words put(String name, String value) => Words(
    english.replaceFirst('{$name}', value),
    portuguese.replaceFirst('{$name}', value),
  );
}
