/** Simplified Chinese translations for onboarding, pairing, mesh, OAuth, restore, crash, voice, and perf flows. */
export const ZH_CN_FLOWS: Readonly<Record<string, string>> = {
  // Language switcher & common punctuation / actions
  "Switch language": "切换语言",
  ".": "。",
  Approve: "批准",
  Back: "返回",
  Cancel: "取消",
  Continue: "继续",
  Copied: "已复制",
  Copy: "复制",
  "Copy failed": "复制失败",
  Deny: "拒绝",
  Details: "详细信息",
  Dismiss: "关闭",
  Done: "完成",
  done: "已完成",
  Expired: "已过期",
  "Not now": "暂不",
  "Open settings": "打开设置",
  Reload: "重新加载",
  Reset: "重置",
  Retry: "重试",
  Skip: "跳过",
  "Try again": "重试",
  "Try now": "立即重试",
  "You are offline": "当前处于离线状态",

  // First run & desktop host start
  "Use this computer or pair a host": "使用此电脑或配对主机",
  "Doriterm can run the terminals and agents on this computer, or show the ones on another computer you pair.":
    "Doriterm 可以直接在此电脑上运行终端和智能体，或显示你配对的其他电脑上的终端和智能体。",
  "Use this computer": "使用此电脑",
  "Pair a host": "配对主机",
  "Pairing a host needs a network.": "配对主机需要网络连接。",
  "Opening setup": "正在打开引导",
  "Opening setup…": "正在打开引导…",
  "This computer's host did not start": "此电脑的主机未能启动",
  "Get herdr-core": "获取 herdr-core",
  "Finding the latest herdr-core…": "正在查找最新版 herdr-core…",
  "Checking that Doriterm signed this herdr-core release…": "正在校验此 herdr-core 版本的 Doriterm 签名…",
  "Downloading herdr-core…": "正在下载 herdr-core…",
  "Checking the download's checksum…": "正在校验下载文件哈希…",
  "Unpacking herdr-core…": "正在解压 herdr-core…",
  "Checking that herdr-core runs on this computer…": "正在检查 herdr-core 能否在此电脑上运行…",
  "Installing herdr-core…": "正在安装 herdr-core…",
  "herdr-core was not installed: {error}": "herdr-core 安装失败：{error}",
  "Install herdr-core": "安装 herdr-core",
  "Retry install": "重试安装",
  "Choose hc…": "选择 hc…",
  "herdr-core was not found on this computer.": "在此电脑上未找到 herdr-core。",
  "Doriterm looks for hc on your PATH. Install herdr-core there, then retry.":
    "Doriterm 会在 PATH 中查找 hc。请将 herdr-core 安装到 PATH 目录后重试。",
  "Install herdr-core there, or point HC_BIN at the hc you have, then retry.":
    "请在该位置安装 herdr-core，或将 HC_BIN 指向现有的 hc，然后重试。",
  "Update herdr-core, or point HC_BIN at a newer hc, then retry.":
    "请更新 herdr-core，或将 HC_BIN 指向较新版本的 hc，然后重试。",
  "Install or update herdr-core, or point HC_BIN at the right hc, then retry.":
    "请安装或更新 herdr-core，或将 HC_BIN 指向正确的 hc，然后重试。",
  "Make the file executable, or point HC_BIN at another hc, then retry.":
    "请为该文件添加可执行权限，或将 HC_BIN 指向其他 hc，然后重试。",
  "Retry. If it keeps happening, Details shows what the host printed.":
    "请重试。如果问题持续出现，可在“详细信息”中查看主机输出。",
  "Close the program using it, then retry.": "请关闭占用该端口的程序后重试。",
  "Another Doriterm host is already running on this computer.": "此电脑上已有另一个 Doriterm 主机正在运行。",
  "Quit it (another Doriterm window, or doriface-host in a terminal), then retry.":
    "请退出它（另一个 Doriterm 窗口或终端中的 doriface-host）后重试。",
  "Doriterm could not run its host program.": "Doriterm 无法运行其主机程序。",
  "Reinstall Doriterm, then retry. If it keeps happening, Details shows why it could not run.":
    "请重新安装 Doriterm 后重试。如果问题持续出现，可在“详细信息”中查看无法运行的原因。",
  "The host took too long to start.": "主机启动超时。",
  "The host stopped while it was starting.": "主机在启动过程中意外停止。",

  // First-run guide card
  "You're set": "已准备就绪",
  "Getting started": "快速上手",
  "Getting started steps": "快速上手步骤",
  "{heading}: every step is done.": "{heading}：所有步骤已完成。",
  "Step {current} of {total}: {label}": "第 {current} 步（共 {total} 步）：{label}",
  "Pair this device": "配对此设备",
  "Start an agent, or open one": "启动或打开一个智能体",
  "See it in the agents list": "在智能体列表中查看",
  "Start a terminal": "启动终端",

  // Unpaired landing, mesh join guide & install guide card
  "Join a mesh": "加入集群",
  "Add this browser as a mesh member with an invite from a machine you can see, or ask a member for one by a call or in person.":
    "使用你身旁机器生成的邀请将此浏览器添加为集群成员，或通过电话或当面向其他成员索取邀请。",
  "This app has its own storage, so it starts as a device of its own and is not paired with anything yet. An app added to the Home Screen keeps separate storage from the Safari tab you installed it from, which is why it asks again. If this app was paired before, iOS cleared its data (it can do that to a Home Screen app's storage), so it needs pairing once more; your machines and their terminals are untouched. Opening or pasting an invite below pairs it in place.":
    "此应用拥有独立存储空间，因此会作为独立设备启动，目前尚未与任何集群配对。添加到主屏幕的应用与安装它的 Safari 标签页使用各自独立的存储，所以会再次提示配对。如果此应用此前曾配对过，说明 iOS 清除了其数据（iOS 可能会清理主屏幕应用的存储），需要重新配对一次；你的机器及其终端不受任何影响。在下方打开或粘贴邀请即可原地完成配对。",
  "This app has its own storage, so it starts as a device of its own and is not paired with anything yet. An installed app keeps separate storage from the tab you installed it from, which is why it asks again. If this app was paired before, the browser cleared its data, so it needs pairing once more. Opening or pasting an invite below pairs it in place.":
    "此应用拥有独立存储空间，因此会作为独立设备启动，目前尚未与任何集群配对。已安装的应用与安装它的浏览器标签页使用各自独立的存储，所以会再次提示配对。如果此应用此前曾配对过，说明浏览器清除了其数据，需要重新配对一次。在下方打开或粘贴邀请即可原地完成配对。",
  "Connect a device": "连接设备",
  "Have an invite from another machine?": "有来自其他机器的邀请？",
  "From a terminal": "从终端连接",
  "Join an existing mesh": "加入现有集群",
  "Already have a mesh? Get an invite": "已有集群？获取邀请",
  "From Desktop or another joined device:": "从桌面端或其他已入网设备：",
  open: "打开",
  Devices: "设备",
  or: "或",
  "Settings → Machines": "设置 → 机器",
  "Connect a device → Phone or browser": "连接设备 → 手机或浏览器",
  ", then paste the link, enter the 8-character code, or scan the QR code below.":
    "，然后在下方粘贴链接、输入 8 位配对码或扫描二维码。",
  "From a terminal on any machine in your mesh:": "从集群中任意一台机器的终端：",
  "run this command and paste the printed link or 8-character code below:":
    "运行此命令，并将输出的链接或 8 位配对码粘贴到下方：",
  Use: "请使用",
  not: "而非",
  "so this browser joins the whole mesh and reaches every machine.":
    "，这样此浏览器将加入整个集群并访问其中的所有机器。",
  "Quick host install": "快速安装主机",
  "No mesh yet? Set up your first machine": "还没有集群？配置你的第一台机器",
  "All downloads & checksums": "全部下载与校验和",
  "Only needed when installing Doriterm on a new computer or server.": "仅在全新电脑或服务器上安装 Doriterm 时需要。",
  "First machine:": "首台机器：",
  "run this command on the machine to set up (or open the Desktop app and choose":
    "在要配置的机器上运行此命令（或打开桌面端应用并选择",
  "), then enter its 8-character pairing code or link above.": "），然后在上方输入其 8 位配对码或链接。",
  "Adding a machine to an existing mesh:": "向现有集群添加机器：",
  run: "在现有成员上运行",
  "on an existing member and": "，在新机器上运行",
  "on the new machine.": "。",
  "Desktop:": "桌面端：",
  "Host CLI:": "主机 CLI：",

  // Storage mark notices
  "This site's storage was cleared": "此站点的存储已被清除",
  "iOS removed this site's data, and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.":
    "iOS 清除了此站点的数据以及用于加入集群的密钥，因此它将作为新设备启动。你的机器及其终端不受任何影响。请在下方打开或粘贴邀请以重新加入。",
  "The browser removed this site's data, and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.":
    "浏览器清除了此站点的数据以及用于加入集群的密钥，因此它将作为新设备启动。你的机器及其终端不受任何影响。请在下方打开或粘贴邀请以重新加入。",
  "Safari cleared this site's data": "Safari 清除了此站点的数据",
  "The browser cleared this site's data": "浏览器清除了此站点的数据",
  "Safari removes a website's data when it goes 7 days without use, and with it the key that joined your mesh. Add Doriterm to the Home Screen (Share, then Add to Home Screen) and join there once: the app keeps its own storage. Your machines and their terminals are untouched.":
    "当网站连续 7 天未使用时，Safari 会清除其数据以及用于加入集群的密钥。请将 Doriterm 添加到主屏幕（点击“共享”，再选择“添加到主屏幕”）并在其中加入一次：主屏幕应用拥有独立存储。你的机器及其终端不受任何影响。",
  "The browser removed this site's data, and with it the key that joined your mesh. Open or paste an invite below to join again. Your machines and their terminals are untouched.":
    "浏览器清除了此站点的数据以及用于加入集群的密钥。请在下方打开或粘贴邀请以重新加入。你的机器及其终端不受任何影响。",
  "This device's storage was cleared": "此设备的存储已被清除",
  "iOS removed this app's data, even though it had agreed to keep it, and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.":
    "尽管此前已同意保留，iOS 仍清除了此应用的数据以及用于加入集群的密钥，因此它将作为新设备启动。你的机器及其终端不受任何影响。请在下方打开或粘贴邀请以重新加入。",
  "iOS removed this app's data and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.":
    "iOS 清除了此应用的数据以及用于加入集群的密钥，因此它将作为新设备启动。你的机器及其终端不受任何影响。请在下方打开或粘贴邀请以重新加入。",
  "The browser removed this app's data, even though it had agreed to keep it, and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.":
    "尽管此前已同意保留，浏览器仍清除了此应用的数据以及用于加入集群的密钥，因此它将作为新设备启动。你的机器及其终端不受任何影响。请在下方打开或粘贴邀请以重新加入。",
  "The browser removed this app's data and with it the key that joined your mesh, so it starts as a new device. Your machines and their terminals are untouched. Open or paste an invite below to join again.":
    "浏览器清除了此应用的数据以及用于加入集群的密钥，因此它将作为新设备启动。你的机器及其终端不受任何影响。请在下方打开或粘贴邀请以重新加入。",
  "This app joins on its own": "此应用需要单独加入",
  "Your Home Screen app is joined": "你的主屏幕应用已加入集群",
  "An app on the Home Screen keeps its storage apart from the browser tab it was added from, so the tab's pairing does not carry over; nothing was cleared. Open or paste an invite below to join this app once.":
    "主屏幕应用的存储与添加它的浏览器标签页相互独立，因此标签页的配对状态不会同步过来；没有任何数据被清除。请在下方打开或粘贴邀请，为此应用加入一次。",
  "This browser tab keeps its storage apart from the Doriterm app on your Home Screen, which stays joined. Open Doriterm from the Home Screen instead; nothing was cleared.":
    "此浏览器标签页的存储与主屏幕上的 Doriterm 应用相互独立，主屏幕应用仍保持已加入状态。请直接从主屏幕打开 Doriterm；没有任何数据被清除。",

  // Invite entry, QR scanning & pairing steps
  "Joining a mesh needs a network. Reconnect, then open or paste an invite.":
    "加入集群需要网络连接。请重新联网后再打开或粘贴邀请。",
  "Paste invite": "粘贴邀请",
  "Invite link or code": "邀请链接或配对码",
  "Paste invite link or 8-character code": "粘贴邀请链接或 8 位配对码",
  "Paste an invite link or enter its 8-character code.": "请粘贴邀请链接或输入 8 位配对码。",
  "This is this app's invite for adding another machine. Run the whole line in that machine's terminal; pasting it here would use up the invite.":
    "这是此应用用于添加其他机器的邀请。请在那台机器的终端中运行整行命令；粘贴到这里会消耗掉该邀请。",
  "Scan the QR code": "扫描二维码",
  "Camera preview, looking for the host's QR code": "摄像头预览，正在查找主机二维码",
  "Point the camera at the host's QR code.": "请将摄像头对准主机上的二维码。",
  "Stop scanning": "停止扫描",
  "No QR code was read": "未读取到二维码",
  "This browser cannot scan codes": "此浏览器不支持扫码",
  "The camera could not read the code": "摄像头无法读取二维码",
  "The camera did not start": "摄像头未能启动",
  "That code is not an invite link: it carries no invite.": "该二维码不是有效的邀请链接：其中不包含邀请信息。",
  "This browser cannot read QR codes. Open the invite link instead.": "此浏览器无法读取二维码，请直接打开邀请链接。",
  "This browser has no camera access. Open the invite link instead.":
    "此浏览器没有摄像头访问权限，请直接打开邀请链接。",
  "The scan was stopped.": "已停止扫描。",
  "No QR code was read. Move closer, or open the invite link instead.":
    "未读取到二维码。请靠近一些，或直接打开邀请链接。",
  "Pairing steps": "配对步骤",
  Host: "主机",
  Pair: "配对",
  Verify: "校验",
  "Pairing needs a network: the code is looked up through the relay. Try again once it is back.":
    "配对需要网络连接：配对码需通过中继查询。请在恢复网络后重试。",
  "Open the invite link a member sent you, or type the code their computer shows.":
    "打开成员发给你的邀请链接，或输入对方电脑上显示的配对码。",
  "Pairing code": "配对码",
  "8 characters, letters and digits": "8 位字母与数字",
  "Enter the 8 characters the host shows.": "请输入主机显示的 8 位配对码。",
  "The code reaches your host through the relay, which only sees encrypted traffic.":
    "配对码通过中继送达主机，中继仅能看到加密流量。",
  "Check the host's key": "核对主机密钥",
  "The host prints the same groups when you run": "在主机上运行以下命令时会输出相同的分组：",
  "Host key (SHA-256)": "主机密钥（SHA-256）",
  "They match": "一致",
  "They don't match": "不一致",
  Paired: "配对成功",
  "This device now reaches the host through the relay, end to end encrypted.":
    "此设备现已通过端到端加密的中继连接到主机。",
  "Open terminals": "打开终端",
  "Pairing did not finish": "配对未完成",
  "Do not pair with this host": "请勿与此主机配对",
  "The key differs from the one your host printed, so this code may have reached another host. Run doriface-host pair again and type the new code.":
    "此密钥与主机输出的不一致，该配对码可能连接到了其他主机。请重新运行 doriface-host pair 并输入新的配对码。",
  "The key differs from the one your host printed, so this link may not come from it. Run doriface-host pair again and use the new link.":
    "此密钥与主机输出的不一致，此链接可能并非来自该主机。请重新运行 doriface-host pair 并使用新的链接。",

  // Mesh invite & join this computer
  "Not joined": "未能加入",
  "Join again": "重新加入",
  "the inviting machine": "发起邀请的机器",
  "Does {inviter} show this code?": "{inviter} 上是否显示此验证码？",
  "Waiting for approval on {inviter}": "正在等待 {inviter} 批准",
  "Join code": "入网验证码",
  "Look at {inviter}'s screen, or ask the person who sent the invite by a call or in person, not in the chat that carried the link. If it shows no code or another one, the invite is not from your mesh.":
    "请查看 {inviter} 的屏幕，或通过电话/当面向发送邀请的人确认（切勿在发送链接的聊天中核对）。如果对方未显示验证码或显示了不同的验证码，说明此邀请并非来自你的集群。",
  "Switch to Safari to approve, then come back.": "请切换到 Safari 完成批准，然后再返回此处。",
  "The codes match": "验证码一致",
  "The codes differ": "验证码不一致",
  "This invite may not come from your mesh. Ask for a new one from a machine you can see. No bundle and no membership were stored.":
    "此邀请可能并非来自你的集群。请从你身旁的机器重新获取邀请。未保存任何集群数据或成员资格。",
  "Ask for a new invite": "索取新邀请",
  "{reason} This invite did not add a membership.": "{reason} 此邀请未添加成员资格。",
  "Resuming this join": "正在恢复此次入网",
  "The session dropped. This browser will continue the same invite and show the same code.":
    "会话已断开。此浏览器将继续使用同一邀请并显示相同的验证码。",
  "Join this mesh": "加入此集群",
  "This browser becomes a member and reaches every machine in the mesh.":
    "此浏览器将成为集群成员，并可访问集群中的每一台机器。",
  "This browser's name": "此浏览器名称",
  "Lowercase letters, digits, dots, underscores and hyphens": "仅支持小写字母、数字、点、下划线和连字符",
  "Join in the home-screen app": "在主屏幕应用中加入",
  "Invite copied": "邀请已复制",
  "In Safari, tap Share, then Add to Home Screen. Open the app and tap Paste invite. No card was sent.":
    "在 Safari 中点击“共享”，然后选择“添加到主屏幕”。打开该应用并点击“粘贴邀请”。尚未发送任何身份卡片。",
  "Could not copy": "复制失败",
  Join: "加入",
  "I meant to add a computer": "我原本想添加一台电脑",
  "On that computer, run this with the invite, then compare the join code on both screens. On Windows, open the invite in the Doriterm app there and choose Join this computer.":
    "在那台电脑上使用该邀请运行下方命令，然后核对两块屏幕上的入网验证码。在 Windows 上，请在 Doriterm 应用中打开该邀请并选择“加入此电脑”。",
  "This computer joined the mesh": "此电脑已加入集群",
  "Open its terminals": "打开其终端",
  "Its terminals show on every device in the mesh. Doriterm keeps running in the background so they stay reachable after this window closes.":
    "它的终端会显示在集群中的每台设备上。关闭此窗口后，Doriterm 会继续在后台运行以保持可访问状态。",
  "Add this computer to the mesh": "将此电脑添加到集群",
  "Its terminals become reachable from every machine and device in the mesh. Join only on an invite from a computer you own.":
    "集群中的每台机器和设备都将可以访问此电脑的终端。请仅接受来自你自己电脑的邀请。",
  "Inviting host": "发起邀请的主机",
  "Host key": "主机密钥",
  "Join this computer": "加入此电脑",
  "Click Join this computer again.": "请再次点击“加入此电脑”。",
  "This invite does not add a computer. Ask for one from the Computer tab.":
    "此邀请不能用于添加电脑，请从“电脑”标签页获取邀请。",
  "This computer's host could not join.": "此电脑的主机无法加入集群。",

  // Pairing & join errors
  "This pairing link comes from an older doriface-host. Run doriface-host pair again.":
    "此配对链接来自旧版 doriface-host，请重新运行 doriface-host pair。",
  "This invite looks changed in transit (chat apps can alter links). Copy it from a code block or scan the QR code.":
    "此邀请在传输过程中似乎被修改了（聊天软件可能会改写链接）。请从代码块中复制或直接扫描二维码。",
  "The host's keys are missing.": "缺少主机密钥。",
  "The relay address is not a WebSocket URL.": "中继地址不是有效的 WebSocket URL。",
  "The host's keys are malformed.": "主机密钥格式无效。",
  "The host ID does not match its signing key.": "主机 ID 与其签名密钥不匹配。",
  "The code doesn't match this host. Check it and try again.": "配对码与此主机不匹配，请核对后重试。",
  "The host refused this code: it was used already or replaced, or it is a mesh invite from doriface-host mesh pair, which adds a machine with doriface-host mesh join and cannot pair this device. Run doriface-host pair for a new device code.":
    "主机拒绝了此配对码：它可能已被使用或替换，或者这是由 doriface-host mesh pair 生成的集群邀请（需使用 doriface-host mesh join 添加机器，无法用于单机配对）。请运行 doriface-host pair 获取新的设备配对码。",
  "The host is not connected to the relay. Start doriface-host and try again.":
    "主机尚未连接到中继。请启动 doriface-host 后重试。",
  "No host is pairing with this code. It may have expired.": "没有主机正在使用此配对码配对，它可能已过期。",
  "Too many attempts for this code. Use the QR code or run doriface-host pair again.":
    "此配对码尝试次数过多。请扫描二维码或重新运行 doriface-host pair。",
  "This pairing link doesn't match this host. Run doriface-host pair again.":
    "此配对链接与此主机不匹配。请重新运行 doriface-host pair。",
  "The host refused this link: it was used already or replaced. Run doriface-host pair again.":
    "主机拒绝了此链接：它已被使用或替换。请重新运行 doriface-host pair。",
  "Too many attempts from this network. Wait a few minutes and try again.":
    "当前网络尝试次数过多，请等待几分钟后重试。",
  "The relay cannot be reached. Check the network and try again.": "无法连接到中继。请检查网络连接后重试。",
  " On iPhone and iPad, tapping an invite opens it in Safari and uses it there: ask for a new code and type it into this app.":
    " 在 iPhone 和 iPad 上，直接点击邀请会在 Safari 中打开并消耗掉该邀请：请索取新的配对码并手动输入到此应用中。",
  "Doriterm could not read the clipboard. Paste the invite into the field with Ctrl+V (Cmd+V on a Mac).":
    "Doriterm 无法读取剪贴板。请使用 Ctrl+V（Mac 上为 Cmd+V）将邀请粘贴到输入框中。",
  "Doriterm reads the clipboard only when you click Paste invite. Click it again, or paste into the field.":
    "Doriterm 仅在你点击“粘贴邀请”时读取剪贴板。请再次点击，或直接粘贴到输入框中。",
  "The clipboard holds no Doriterm invite link. Copy the whole link, or type its code into the field.":
    "剪贴板中没有 Doriterm 邀请链接。请复制完整链接，或在输入框中输入配对码。",
  "The relay's answer is malformed.": "中继返回的响应格式无效。",
  "The relay answered {status}. Try a new code.": "中继返回状态码 {status}，请尝试新的配对码。",
  "The host refused this invite: it was used already or replaced. Run doriface-host mesh pair again.":
    "主机拒绝了此邀请：它已被使用或替换。请重新运行 doriface-host mesh pair。",
  "No host is inviting with this code. It may have expired.": "没有主机正在使用此邀请码发起邀请，它可能已过期。",
  "Too many attempts for this code. Run doriface-host mesh pair again.":
    "此邀请码尝试次数过多。请重新运行 doriface-host mesh pair。",
  "This invite doesn't match the host it names. Run doriface-host mesh pair again.":
    "此邀请与目标主机不匹配。请重新运行 doriface-host mesh pair。",
  "this browser is in mesh {meshId} already": "此浏览器已加入集群 {meshId}",
  "This machine needs an update, or this invite is for a computer. Ask for one for a phone or browser in Connect a device.":
    "该机器需要更新，或者此邀请是用于添加电脑的。请在“连接设备”中获取适用于手机或浏览器的邀请。",

  // OAuth / Remote MCP authorization
  "Opening a one-time mesh invite…": "正在生成一次性集群邀请…",
  "Connecting MCP device to your mesh…": "正在将 MCP 设备连接到你的集群…",
  "Approving device on your host…": "正在主机上批准此设备…",
  "Finishing authorization…": "正在完成授权…",
  "Authorization denied": "授权已拒绝",
  "The join request was denied on your machine. You can try again or deny access.":
    "该入网请求已在你的机器上被拒绝。你可以重试或拒绝访问。",
  "Authorization expired": "授权已过期",
  "The invite or confirmation code expired. Request a fresh invite and try again.":
    "邀请或验证码已过期。请重新获取邀请后再试。",
  "Authorization failed": "授权失败",
  "Could not finish authorizing this device. Try again.": "无法完成此设备的授权，请重试。",
  "Could not validate this authorization request.": "无法验证此授权请求。",
  "Enter a device name.": "请输入设备名称。",
  "Use 1-32 lowercase letters, digits, dots, underscores, or hyphens.":
    "请使用 1–32 位小写字母、数字、点、下划线或连字符。",
  "Could not deny authorization": "无法拒绝授权",
  "Authorize {client}": "授权 {client}",
  "Redirects back to {target}": "完成后将返回 {target}",
  Permissions: "权限说明",
  "Full cluster terminal, command, and file access across your machines. No device or mesh administration.":
    "允许访问集群内所有机器的终端、命令与文件，但不包含设备或集群管理权限。",
  "Lowercase letters, digits, dots, underscores, and hyphens (1-32 characters).":
    "仅支持小写字母、数字、点、下划线和连字符（1–32 个字符）。",
  "Checking authorization request…": "正在检查授权请求…",
  "Authorization request invalid": "授权请求无效",
  "Cannot authorize this request": "无法授权此请求",
  "Cancelling authorization…": "正在取消授权…",
  "Returning to {target}…": "正在返回 {target}…",
  "Doriterm Desktop": "Doriterm 桌面端",
  "Verify this 6-digit code matches the popup on {where}, then click Approve in Doriterm Desktop.":
    "请确认此 6 位验证码与 {where} 弹窗中显示的一致，然后在 Doriterm 桌面端中点击“批准”。",
  "Could not confirm code": "无法确认验证码",
  "Waiting for approval in Doriterm Desktop…": "正在等待 Doriterm 桌面端批准…",
  "Code matches": "验证码一致",
  "Device name": "设备名称",
  "Mesh invite link or 8-character code": "集群邀请链接或 8 位配对码",
  "In Doriterm Desktop, open Connect a device → Phone or browser to copy the link, or run doriface-host mesh pair.":
    "在 Doriterm 桌面端中打开“连接设备 → 手机或浏览器”复制链接，或运行 doriface-host mesh pair。",
  "Could not start authorization": "无法启动授权",
  "Paste a mesh invite link or enter an 8-character code.": "请粘贴集群邀请链接或输入 8 位配对码。",
  "This looks like a computer install command. Open Connect a device → Phone or browser and copy the invite link, or run doriface-host mesh pair.":
    "这看起来像是一条电脑安装命令。请打开“连接设备 → 手机或浏览器”复制邀请链接，或运行 doriface-host mesh pair。",
  "This is a single-machine pairing link (missing m=1). Open Connect a device → Phone or browser or run doriface-host mesh pair for a mesh invite.":
    "这是一个单机配对链接（缺少 m=1）。请打开“连接设备 → 手机或浏览器”或运行 doriface-host mesh pair 获取集群邀请。",
  "Paste a mesh invite link or enter an 8-character code from doriface-host mesh pair.":
    "请粘贴集群邀请链接或输入 doriface-host mesh pair 输出的 8 位配对码。",
  "Invalid authorization request ({status}).": "授权请求无效（{status}）。",
  "Authorization server returned an incomplete request summary.": "授权服务器返回的请求摘要不完整。",
  "Could not start device pairing ({status}).": "无法启动设备配对（{status}）。",
  "Authorization server returned an incomplete join challenge.": "授权服务器返回的入网质询信息不完整。",
  "Could not confirm join code ({status}).": "无法确认入网验证码（{status}）。",
  "Could not read authorization status ({status}).": "无法读取授权状态（{status}）。",
  "Authorization server returned an unknown session status.": "授权服务器返回了未知的会话状态。",
  "Could not deny authorization ({status}).": "无法拒绝授权（{status}）。",
  "Authorization timed out. Try again.": "授权已超时，请重试。",
  "This join request already ended.": "此入网请求已结束。",
  "This host did not open a mesh invite. Update doriface-host or paste an invite manually.":
    "此主机未能打开集群邀请。请更新 doriface-host 或手动粘贴邀请。",
  "The mesh invite ended before authorization could finish.": "集群邀请在授权完成前已失效。",
  "The host did not show this authorization join request in time.": "主机未能及时显示此授权入网请求。",
  "The host did not confirm the mesh approval in time.": "主机未能及时确认集群批准结果。",
  "The join request expired before the host approved it.": "入网请求在主机批准前已过期。",

  // Mesh join approval card, disconnect dialog, attention banners & member rows
  "Approve only if it shows the same code. It will reach every machine in this mesh.":
    "仅在对方显示相同验证码时批准。批准后它将可访问此集群中的所有机器。",
  "Approve only if it shows the same code. It joins this mesh as a machine.":
    "仅在对方显示相同验证码时批准。批准后它将作为一台机器加入此集群。",
  "Approve only if the agent shows the same code. It can read and type into your terminals, run commands and write files on this computer.":
    "仅在该智能体显示相同验证码时批准。批准后它可以读取并输入你的终端、运行命令以及在此电脑上写入文件。",
  "{name} wants to join": "{name} 请求加入",
  "The agent {name} wants to connect": "智能体 {name} 请求连接",
  "Invite from {holder} · ends in {remaining}": "来自 {holder} 的邀请 · 剩余 {remaining}",
  "Invite from {holder} · ends in {remaining} · {more} more in Settings":
    "来自 {holder} 的邀请 · 剩余 {remaining} · 设置中还有 {more} 条",
  "Update the inviting machine to compare a join code.": "请更新发起邀请的机器以比对入网验证码。",
  "Disconnect {name}…": "断开 {name}…",
  "Disconnect {name}?": "断开 {name}？",
  "{name} leaves this mesh at once and can't reconnect until it's paired again.":
    "{name} 将立即离开此集群，重新配对前无法再次连接。",
  Disconnect: "断开连接",
  "Disconnect…": "断开连接…",
  "Also leaving with it: {names}.": "以下成员也将一并离开：{names}。",
  "{name} was not disconnected": "未能断开 {name}",
  "{name} asked to join": "{name} 曾请求加入",
  "through {holder}; its offer ended {age} ago": "经由 {holder}；邀请已于 {age} 前过期",
  "Sending the answer to {holder}": "正在将响应发送至 {holder}",
  "Waiting for {name} to confirm the code": "正在等待 {name} 确认验证码",
  "Denied: the codes differed. Open a new invite.": "已拒绝：验证码不一致。请重新生成邀请。",
  "{holder} no longer holds this join: it expired or was answered elsewhere. Open a new invite.":
    "{holder} 不再持有此入网请求：它可能已过期或已在其他位置处理。请重新生成邀请。",
  "{holder} refused that answer: {reason}": "{holder} 拒绝了该响应：{reason}",
  browser: "浏览器",
  machine: "机器",
  "AI agent": "AI 智能体",
  'Approve "{name}" ({kind})?': "批准“{name}”（{kind}）加入？",
  "through {holder}, offer open for {left} more": "经由 {holder}，邀请还剩 {left} 有效",
  "Approve only if the joining screen shows the same code. Look at it, or ask by a call or in person, not in the chat that carried the link.":
    "仅在入网设备的屏幕上显示相同验证码时批准。请直接查看屏幕，或通过电话/当面确认，切勿在发送链接的聊天中核对。",
  "{name}'s key": "{name} 的密钥",
  "Approving gives {name} control of every machine in this mesh.": "批准后，{name} 将获得此集群中所有机器的控制权。",
  "Approving lets the agent {name} read and type into your terminals, run commands and write files on this computer.":
    "批准后，智能体 {name} 将可以读取并输入你的终端、运行命令以及在此电脑上写入文件。",
  "removed by a backdated revoke from {name}'s key that this mesh cannot decide":
    "因 {name} 的密钥发起了集群无法裁决的回溯撤销而被移除",
  "Re-found the mesh": "重建集群",
  "The mesh failed closed: no key of {revokedKey}'s gets in, and {who} cannot rejoin this mesh. On {who}, leave and found a new mesh, or rotate its keys.":
    "集群已安全熔断：{revokedKey} 的任何密钥均无法进入，且 {who} 无法重新加入此集群。请在 {who} 上退出并创建新集群，或轮换其密钥。",
  "Copy the re-found command": "复制重建集群命令",
  '"{name}" and its fallback names are taken on this host\'s core ({member}).':
    "“{name}”及其备用名称已被此主机核心（{member}）占用。",
  'herdr refused the name "{name}": {message}': "herdr 拒绝了名称“{name}”：{message}",
  "Another machine here answers with {member}'s core.": "此处的另一台机器使用了 {member} 的核心进行响应。",
  "The line to {member} has been up for 60 s without connecting.": "到 {member} 的链路已保持 60 秒但未能建立连接。",
  "This host may have been revoked.": "此主机可能已被撤销。",
  "This host was revoked and only reads the mesh until {day}.": "此主机已被撤销，在 {day} 前仅能以只读方式访问集群。",
  "This host was revoked by {by} and only reads the mesh until {day}.":
    "此主机已被 {by} 撤销，在 {day} 前仅能以只读方式访问集群。",
  "This host was removed by a revoke this mesh cannot decide.": "此主机因一项集群无法裁决的撤销操作而被移除。",
  "Its record counter is behind (file {file}, mesh {mesh}); it syncs before it signs.":
    "其记录计数器落后（本地文件 {file}，集群 {mesh}）；需先完成同步才能签名。",
  "The host gives a reason this app does not know yet. Update the app to see it.":
    "主机返回了此应用尚不识别的原因，请更新应用以查看详情。",
  "The status document disagrees with machine.list": "状态文档与 machine.list 不一致",
  "It was written for another host. ": "该文档是为另一台主机写入的。",
  "machine.list shows {names} differently. ": "machine.list 对 {names} 显示的状态不同。",
  "Anyone connected to this host can rewrite the document, so trust what the machines list shows.":
    "任何连接到此主机的客户端都可以改写该文档，请以机器列表显示的实际状态为准。",
  "Mesh sync is stuck": "集群同步已卡住",
  "The mesh log is filling up": "集群日志即将写满",
  "It holds {records} of {max} records. Past {openMax}, only removing a machine still fits.":
    "当前已保存 {records} / {max} 条记录。超过 {openMax} 条后，将仅允许执行移除机器的操作。",
  "The mesh log is full ({records} records). Only removing a machine still fits.":
    "集群日志已满（{records} 条记录）。目前仅允许执行移除机器的操作。",
  "The mesh log is full ({records} records). Nothing more fits, removals included.":
    "集群日志已满（{records} 条记录）。包括移除操作在内，已无法再写入任何记录。",
  "The relay is limiting this address": "中继正在对该地址限流",
  "Other hosts behind the same address share its limit, so new lines open more slowly for now.":
    "位于同一出口地址下的其他主机共享限额，因此当前建立新连接会变慢。",
  "{name} joined the mesh": "{name} 已加入集群",
  "Admitted by {admitter} on {day}. Its key is ": "由 {admitter} 于 {day} 准入，其密钥为 ",
  "this host": "本主机",
  connected: "已连接",
  connecting: "正在连接",
  unreachable: "无法访问",
  "no herdr there": "未检测到 herdr",
  "incompatible herdr": "herdr 版本不兼容",
  "needs login": "需要登录",
  "not added here": "未在此处添加",
  "a state this app does not know": "此应用未知的状态",
  "session open now": "当前会话已打开",
  "no session now": "当前无会话",
  "Could not copy: select the command and copy it.": "复制失败：请手动选中命令并复制。",
  "over an older host's member cap": "超出旧版主机的成员数量上限",
  "last sync {age} ago": "上次同步于 {age} 前",
  founder: "创建者",
  "{count} record": "{count} 条记录",
  "{count} records": "{count} 条记录",
  Fingerprint: "指纹",
  "Machine ID": "机器 ID",
  "Admitted by": "准入者",
  "Pending records": "待同步记录",
  "If its key is lost": "如果其密钥丢失",
  "A revoke of {name} written here could not be decided; re-found the mesh.":
    "在此处发起的 {name} 撤销操作无法被集群裁决；请重建集群。",
  "A revoke of {name} written here could not be decided; revoke it from {ask}.":
    "在此处发起的 {name} 撤销操作无法被集群裁决；请从 {ask} 执行撤销。",
  "Copy the command that revokes {name}": "复制撤销 {name} 的命令",
  "Adding this device to your mesh…": "正在将此设备添加到你的集群…",
  "Your machine has not added this device yet: {reason}": "你的机器尚未添加此设备：{reason}",
  "Update this client to approve with the join code.": "请更新此客户端以使用入网验证码进行批准。",
  "{machine} is not in this mesh now, so its joins are not answered from here.":
    "{machine} 当前不在此集群中，因此无法从此处响应其入网请求。",
  "This computer's host closed the connection.": "此电脑的主机关闭了连接。",
  "This computer's host is not in a mesh on the relay yet.": "此电脑的主机尚未在中继上加入集群。",
  "An invite is open on this computer: this device is added once it is used or expires.":
    "此电脑上已有一个打开的邀请：该邀请被使用或过期后将自动添加此设备。",
  "This computer's host did not open an invite for this device. Update doriface-host.":
    "此电脑的主机未能为此设备生成邀请，请更新 doriface-host。",
  "The invite ended before this device used it.": "邀请在此设备使用前已结束。",
  "This device's join was already approved, and did not finish.": "此设备的入网请求此前已批准，但未能完成。",
  "This device's join ended before this computer approved it.": "此设备的入网请求在此电脑批准前已结束。",
  "This computer's host did not show this device's join.": "此电脑的主机未显示此设备的入网请求。",
  "This computer's host did not answer this device's approval.": "此电脑的主机未响应此设备的批准请求。",
  "This device's join lost its invite.": "此设备的入网流程丢失了邀请信息。",
  "This computer's host is not a machine of this device's mesh.": "此电脑的主机不属于此设备所在的集群。",

  // Passkey restore
  "A member declined this restore. Ask a member for an invite, and to remove the old device.":
    "有成员拒绝了此次恢复请求。请向成员索取新邀请，并请其移除旧设备。",
  "This mesh cannot restore with a passkey yet. Ask a member for an invite, and to remove the old device.":
    "此集群暂不支持使用通行密钥恢复。请向成员索取新邀请，并请其移除旧设备。",
  "Ask a member for an invite, and to remove the old device.": "请向成员索取新邀请，并请其移除旧设备。",
  "Device restored. Passkey restore is off.": "设备已恢复。通行密钥恢复当前已关闭。",
  "You can set it up again in Settings.": "你可以在“设置”中重新开启。",
  "Open Doriterm": "打开 Doriterm",
  "Passkey restore": "通行密钥恢复",
  "Waiting for a mesh member": "正在等待集群成员批准",
  "Compare this code with the member approving the restore:": "请与批准此次恢复的成员核对此验证码：",
  "Restore with a passkey": "使用通行密钥恢复",
  "Check for approval": "检查批准状态",
  "Cancel restore": "取消恢复",
  "The machine no longer has this restore request.": "该机器已不再持有此恢复请求。",
  "The machine did not accept the answer.": "该机器未接受此响应。",
  "{name} was restored on a new device": "{name} 已在新设备上恢复",
  "Readmitted at": "重新准入时间：",
  "Allow {name} to restore on a new device?": "允许 {name} 在新设备上恢复吗？",
  "Ask for the code shown on the new device to confirm that this is the request you expect.":
    "请向新设备索取其显示的验证码，以确认这是你预期的恢复请求。",
  "Restore comparison code": "恢复比对码",
  "Allow restore": "允许恢复",
  "Deny restore": "拒绝恢复",
  "This browser does not support passkey PRF and largeBlob.": "此浏览器不支持通行密钥的 PRF 和 largeBlob 扩展。",
  "The restore passkey was not created.": "未能创建恢复通行密钥。",
  "This passkey does not support PRF and largeBlob.": "此通行密钥不支持 PRF 和 largeBlob 扩展。",
  "This passkey has no restore locator. Ask a member for an invite, and to remove the old device.":
    "此通行密钥中不包含恢复定位信息。请向成员索取新邀请，并请其移除旧设备。",
  "The restore locator was not written.": "未能写入恢复定位信息。",
  "This passkey did not return a PRF output.": "此通行密钥未返回 PRF 输出。",
  "The restore passkey was not selected.": "未选择恢复通行密钥。",
  "No current holder could open this passkey’s restore data. Ask a member for an invite, and to remove the old device.":
    "当前没有可用持有者能够解开此通行密钥的恢复数据。请向成员索取新邀请，并请其移除旧设备。",
  "No saved holder is still a member. Ask for an invite.": "已保存的持有者均已不再是集群成员，请索取新邀请。",
  "The member was not readmitted. Ask a member for an invite, and to remove the old device.":
    "该成员未能重新准入。请向成员索取新邀请，并请其移除旧设备。",
  "The new device was not admitted by the verified roster. Ask a member for an invite, and to remove the old device.":
    "已验证的成员名册未准入此新设备。请向成员索取新邀请，并请其移除旧设备。",
  "The holder left the mesh during readmission.": "持有者在重新准入过程中离开了集群。",
  "Two current machines must be available to set up passkey restore.":
    "至少需要两台当前在线的机器才能开启通行密钥恢复。",
  "Some machines did not confirm removal. Bring them online and try again.":
    "部分机器未能确认移除操作。请让它们上线后重试。",
  "Two current machines are needed to keep passkey restore on.": "至少需要两台当前机器才能维持通行密钥恢复开启。",
  "Not every holder accepted the restore key.": "并非所有持有者都接受了恢复密钥。",
  "This device is no longer a current mesh member. Ask for an invite.": "此设备已不再是当前集群成员，请索取新邀请。",

  // Routes, connecting state & host failures
  "Connecting to your host": "正在连接到你的主机",
  "Opening the session.": "正在建立会话。",
  "Opening pairing": "正在打开配对",
  "Opening pairing…": "正在打开配对…",
  "This pairing link cannot be used": "无法使用此配对链接",
  Run: "请重新运行",
  "again and open the new link.": "并打开新生成的链接。",
  "Enter an invite": "输入邀请",
  "Starting Doriterm": "正在启动 Doriterm",
  "Starting Doriterm…": "正在启动 Doriterm…",
  "Could not read this browser's membership": "无法读取此浏览器的成员资格",
  "Loading the workspace": "正在加载工作区",
  "Loading the workspace…": "正在加载工作区…",
  "The app works offline, but reaching your host needs a network.": "应用支持离线打开，但连接主机需要网络连接。",
  "Cannot reach your host": "无法连接到你的主机",
  "{reason} Trying again in {seconds} s.": "{reason} 将在 {seconds} 秒后重试。",
  "The secure connection to your host failed. If the host was set up again, pair this device again.":
    "与主机的加密连接失败。如果该主机曾重新配置，请重新配对此设备。",
  "Your host's identity was refused. Restart doriface-host on it.":
    "主机的身份验证被拒绝，请在该机器上重启 doriface-host。",
  "Your host isn't connected right now. Check that its computer is awake and doriface-host is running.":
    "主机当前未连接。请确认该电脑已唤醒且 doriface-host 正在运行。",
  "Your host didn't answer in time. It may be busy or on a slow network.": "主机未能及时响应，它可能正忙或网络较慢。",
  "There were too many attempts in a short time. Wait a minute.": "短时间内尝试次数过多，请等待一分钟后再试。",
  "Your host isn't answering. Check that its computer is on and doriface-host is running.":
    "主机无响应。请确认该电脑已开机且 doriface-host 正在运行。",
  "Your host's herdr-core is {version}, and Doriterm needs {need} or newer. Run doriface-host --install-hc on that computer.":
    "主机的 herdr-core 版本为 {version}，而 Doriterm 需要 {need} 或更高版本。请在该电脑上运行 doriface-host --install-hc。",
  "Your host's herdr-core is too old for Doriterm, which needs {need} or newer. Run doriface-host --install-hc on that computer.":
    "主机的 herdr-core 版本过旧，Doriterm 需要 {need} 或更高版本。请在该电脑上运行 doriface-host --install-hc。",
  "Your host's herdr-core is missing {methods}, which Doriterm needs. Run doriface-host --install-hc on that computer.":
    "主机的 herdr-core 缺少 Doriterm 所需的 {methods}。请在该电脑上运行 doriface-host --install-hc。",
  "Your host's herdr-core is newer than this Doriterm understands. Update Doriterm.":
    "主机的 herdr-core 版本高于当前 Doriterm 支持的范围，请更新 Doriterm。",
  "The host does not know this device anymore. Pair it again.": "主机已不再识别此设备，请重新配对。",
  "This computer's host no longer accepts this page's token. Set the token it prints now in Settings.":
    "此电脑的主机已不再接受当前页面的令牌。请在“设置”中填入主机最新输出的令牌。",
  "The loopback address must be on this computer: /v1/hc on 127.0.0.1, ::1 or localhost. The token was not sent.":
    "回环地址必须位于本机：127.0.0.1、::1 或 localhost 上的 /v1/hc。未发送令牌。",
  "The loopback address must be on this computer: /v1/push on 127.0.0.1, ::1 or localhost. The token was not sent.":
    "回环地址必须位于本机：127.0.0.1、::1 或 localhost 上的 /v1/push。未发送令牌。",

  // Crash screens
  "Doriterm stopped drawing": "Doriterm 渲染中断",
  "It hit an error it could not draw past. Your terminals keep running on the host.":
    "界面遇到了无法恢复的渲染错误。你的终端仍在主机上正常运行。",
  "Copy details": "复制详情",
  "Copying was refused: the details are selected below.": "剪贴板访问被拒绝：已在下方选中详细内容。",

  // Telemetry & Voice dictation
  "Disabled by environment configuration.": "已由环境配置禁用。",
  "Dictate into {target}": "语音听写到 {target}",
  "Dictation unavailable": "语音听写不可用",
  "This browser has no speech recognition, so dictation is off here. Chrome, Edge and Safari have it.":
    "此浏览器不支持语音识别，因此听写功能在此不可用。Chrome、Edge 和 Safari 支持该功能。",
  "Dictation needs a secure (https) page, and this one was opened over plain http.":
    "语音听写需要安全的 HTTPS 页面，而当前页面是通过明文 HTTP 打开的。",
  "The desktop app can't dictate here yet. For dictation, use Doriterm in Chrome or Safari; here, type instead.":
    "桌面端应用暂不支持在此听写。如需听写，请在 Chrome 或 Safari 中使用 Doriterm；此处请直接键入。",
  "The Windows app can't dictate yet. For dictation, use Doriterm in Chrome or Edge; here, type instead.":
    "Windows 应用暂不支持听写。如需听写，请在 Chrome 或 Edge 中使用 Doriterm；此处请直接键入。",

  // Browser baseline check
  "Update your browser": "请更新你的浏览器",
  "Doriterm needs {baseline} or newer. Update this browser, or open Doriterm in one of those.":
    "Doriterm 需要 {baseline} 或更高版本。请更新当前浏览器，或改用上述浏览器打开 Doriterm。",
  "This browser is missing: {missing}.": "当前浏览器缺少以下特性：{missing}。",

  // Performance diagnostics (/perf)
  "Measuring main thread…": "正在测量主线程…",
  "Measuring worker…": "正在测量 Worker…",
  "Refresh-rate probe": "刷新率探测",
  "Back to the app": "返回应用",
  "Run frame test": "运行帧率测试",
  "Frame test phase": "帧率测试阶段",
  "Scroll controller": "滚动控制器",
  "Scroll controller rate": "滚动控制器速率",
  "Updates/s {rate}": "更新/秒 {rate}",
  "Unique values/s {rate}": "唯一值/秒 {rate}",
  "Swipe or scroll in any direction": "向任意方向滑动或滚动",
  "Main thread canvas": "主线程画布",
  "Main thread rate": "主线程帧率",
  "Frames/s {fps}": "帧/秒 {fps}",
  "Worker canvas": "Worker 画布",
  "Worker rate": "Worker 帧率",
  "OffscreenCanvas is not available here": "当前环境不支持 OffscreenCanvas",
  "DPR {dpr} · Screen {screenSize}": "DPR {dpr} · 屏幕 {screenSize}",
  "Copy results": "复制结果",
  "First screen after a load": "加载后首屏呈现",
  "Tap to next paint": "点击到下一帧绘制",
  "Tap to terminal drawn": "点击到终端绘制完成",
  "Timings on this device": "本设备耗时统计",
  "Copy timings": "复制耗时",
  "Nothing timed yet: use the app, then come back.": "尚无耗时记录：请先使用应用再返回查看。",
  "Timings for {build}": "{build} 的耗时统计",
  "none yet": "暂无",
  "median {p50} ms, 90% {p90} ms, worst {max} ms ({n})": "中位数 {p50} ms，P90 {p90} ms，最慢 {max} ms（{n} 次）",
  "Reattach history": "重连恢复记录",
  "Reattach counts": "重连恢复计数",
  "Nothing missed {count}": "无遗漏 {count}",
  "Read back {count}": "已回读 {count}",
  "Gap {count}": "存在缺口 {count}",
  "Lines added {count}": "补增行数 {count}",

  // Mobile devices, viewer menu & terminal resize veil
  "Add a device": "添加设备",
  "Needs attention": "需要处理",
  "Markdown view: {mode}": "Markdown 视图：{mode}",
  "Resizing…": "正在调整大小…",

  // Voice copy updates, herdr-core setup & desktop key gate
  "Dictation didn't start": "听写未能启动",
  "The speech recognizer on this computer failed to start. Nothing was typed. Try again. If it fails again, report the message below.":
    "此电脑上的语音识别器启动失败，未输入任何内容。请重试；如果仍然失败，请反馈下方错误信息。",
  "Dictation in {language} doesn't work on this PC": "此电脑不支持 {language} 听写",
  "Windows has no offline speech recognizer for {language} here. You can dictate in English: choose English (United States) in Settings > Voice input. If English is missing too, add its speech pack in Windows Settings. No audio left this PC.":
    "Windows 在此设备上未安装 {language} 的离线语音识别器。你可以改用英语听写：在“设置 > 语音输入”中选择“英语（美国）”。如果英语也缺失，请在 Windows 设置中添加对应的语音包。没有任何音频离开此电脑。",
  "Checking for herdr-core…": "正在检查 herdr-core…",
  "Verifying herdr-core…": "正在验证 herdr-core…",
  "Setting up this computer": "正在配置此电脑",
  "Doriterm installs herdr-core, which runs your terminals, for your user only.":
    "Doriterm 将仅为当前用户安装用于运行终端的 herdr-core。",
  "Doriterm is locked": "Doriterm 已锁定",
  "Unlock it to reach your terminals.": "请解锁以访问你的终端。",
};
