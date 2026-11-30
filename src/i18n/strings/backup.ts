export default {
  en: {
    title: 'Back Up Prikey',
    warning:
      'Anyone who has this prikey can spend its coins. Write it down offline — never store it in a photo, chat, or cloud note.',
    revealPrikey: 'Reveal Prikey',
    hidePrikey: 'Hide Prikey',
    copyCipher: 'Copy Cipher',
    cipherHint:
      'Copies the password-encrypted prikey as JSON. Safe to store — requires your password to decrypt.',
    copiedTitle: 'Copied',
    cipherCopiedMsg:
      'Encrypted prikey cipher copied to clipboard. You can import it with the same password.',
    confirmSaved: "I've Saved It",
    confirmHint: 'Reveal or copy the key first, then confirm.',
    alreadyBackedUp: 'Backed up',

    badgeBackedUp: 'Backed up',
    badgeNotBackedUp: 'Not backed up',

    newAccountMsg:
      'Your account is ready and its first key has been generated for you.',
    promptTitle: 'Back Up This Key',
    promptMsg:
      'This prikey exists only on this device. If you lose the device or forget your password, the coins are gone. Back it up now?',
    backupNow: 'Back Up Now',
    later: 'Later',

    switchWarnTitle: 'Key Not Backed Up',
    switchWarnMsg:
      'You are switching to a key that has never been backed up. If this device is lost, its coins cannot be recovered.',
    switchContinue: 'Switch Anyway',
    watchOnlyNoPrikey: 'This key is watch-only — there is no prikey to back up.',
    confirmHintExposed: 'Store it somewhere only you can reach, then confirm.',
    reminderTitle: 'Back up this prikey',
    reminderMsg: 'This identity\'s prikey has never been backed up. If you lose this device or forget your password, the coins on it are gone for good.',
  },
  zh: {
    title: '备份私钥',
    warning:
      '任何拿到此私钥的人都可以花费其中的币。请离线抄写保存 — 切勿存入相册、聊天记录或云端笔记。',
    revealPrikey: '显示私钥',
    hidePrikey: '隐藏私钥',
    copyCipher: '复制密文',
    cipherHint: '将密码加密后的私钥复制为 JSON。可安全保存 — 解密时需要您的密码。',
    copiedTitle: '已复制',
    cipherCopiedMsg: '加密私钥密文已复制到剪贴板。您可以使用相同的密码导入它。',
    confirmSaved: '我已备份',
    confirmHint: '请先显示或复制私钥，再确认备份。',
    alreadyBackedUp: '已备份',

    badgeBackedUp: '已备份',
    badgeNotBackedUp: '未备份',

    newAccountMsg: '您的账户已创建，并已为您生成第一个密钥。',
    promptTitle: '备份此密钥',
    promptMsg:
      '此私钥仅存在于本设备。若设备丢失或忘记密码，其中的币将无法找回。现在备份吗？',
    backupNow: '立即备份',
    later: '稍后',

    switchWarnTitle: '密钥未备份',
    switchWarnMsg:
      '您正在切换到一个从未备份过的密钥。若本设备丢失，其中的币将无法找回。',
    switchContinue: '仍然切换',
    watchOnlyNoPrikey: '此密钥为只读——没有可备份的私钥。',
    confirmHintExposed: '将其存放在只有您能接触到的地方，然后确认。',
    reminderTitle: '备份此私钥',
    reminderMsg: '此身份的私钥从未备份过。如果您丢失此设备或忘记密码，其中的币将永久丢失。',
  },
};
