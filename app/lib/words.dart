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
