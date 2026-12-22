(function () {
  const { metro, patcher, plugin, storage: st, ui } = vendetta;
  const { React, ReactNative: RN } = metro.common;
  const { Forms } = ui.components;
  const cfg = plugin.storage;
  const h = React.createElement;
  const unpatch = [];

  const DEFAULTS = { logDeleted: true, logEdits: true };
  const toast = (m) => { try { ui.toasts.showToast(m); } catch (e) {} };
  const warn = (m, e) => { try { vendetta.logger.error(m, e); } catch (_) {} };
  const attempt = (f) => { try { return f(); } catch (e) { warn("Erreur", e); } };

  // ---------- Message logger (en mémoire uniquement) ----------
  const deleted = new Map(); // id -> channelId
  const edits = new Map(); // id -> toutes les versions du texte

  const formatEdits = (v) => v.map((t, i) => (i < v.length - 1 ? t + " `(avant modif)`" : t)).join("\n");

  function patchLogger() {
    const D = metro.common.FluxDispatcher;
    const Messages = metro.findByStoreName("MessageStore");
    const Users = metro.findByStoreName("UserStore");
    if (!D || !Messages) return toast("Message Logger : version de Discord non prise en charge");

    // Tes propres messages et les messages éphémères ne sont jamais conservés
    const loggable = (m) => {
      const me = Users && Users.getCurrentUser && Users.getCurrentUser();
      return m && m.author && !(me && m.author.id === me.id) && !((m.flags || 0) & 64);
    };

    unpatch.push(patcher.before("dispatch", D, (args) => {
      try {
        const ev = args[0];
        if (!ev || ev.msgLoggerSkip) return;

        if (ev.type === "MESSAGE_DELETE" && cfg.logDeleted) {
          const m = Messages.getMessage(ev.channelId, ev.id);
          if (!loggable(m)) return;
          const already = deleted.has(ev.id);
          deleted.set(ev.id, ev.channelId);
          const content = already ? m.content : "🗑️ **Supprimé**" + (m.content ? " : " + m.content : "");
          return [{ type: "MESSAGE_UPDATE", guildId: ev.guildId, message: { id: ev.id, channel_id: ev.channelId, content } }];
        }

        if (ev.type === "MESSAGE_UPDATE" && cfg.logEdits) {
          const n = ev.message;
          if (!n || typeof n.content !== "string" || !n.edited_timestamp) return;
          const m = Messages.getMessage(n.channel_id, n.id);
          if (!loggable(m)) return;
          const versions = edits.get(n.id) || [m.content || ""];
          if (versions[versions.length - 1] !== n.content) versions.push(n.content);
          if (versions.length < 2) return;
          edits.set(n.id, versions);
          return [Object.assign({}, ev, { message: Object.assign({}, n, { content: formatEdits(versions) }) })];
        }
      } catch (e) { warn("Logger", e); }
    }));
  }

  function clearDeleted() {
    const n = deleted.size;
    deleted.forEach((channelId, id) => attempt(() =>
      metro.common.FluxDispatcher.dispatch({ type: "MESSAGE_DELETE", id, channelId, msgLoggerSkip: true })));
    deleted.clear();
    return n;
  }

  // ---------- Réglages ----------
  function Settings() {
    st.useProxy(cfg);
    const sw = (key, label, subLabel) => h(Forms.FormSwitchRow, {
      key, label, subLabel, value: !!cfg[key], onValueChange: (v) => { cfg[key] = v; }
    });
    return h(RN.ScrollView, { style: { flex: 1 }, contentContainerStyle: { paddingBottom: 40 } },
      sw("logDeleted", "Garder les messages supprimés", "Marqués 🗑️, jusqu'à la fermeture de l'appli"),
      sw("logEdits", "Garder les messages modifiés", "Affiche l'ancien texte au-dessus du nouveau"),
      h(Forms.FormRow, { key: "clear", label: "Effacer les messages gardés", subLabel: "Retire du chat les messages supprimés", onPress: () => { const n = clearDeleted(); toast(n ? n + " message(s) effacé(s)" : "Rien à effacer"); } })
    );
  }

  return {
    onLoad() {
      for (const k in DEFAULTS) if (cfg[k] === undefined) cfg[k] = DEFAULTS[k];
      attempt(patchLogger);
    },
    onUnload() {
      attempt(clearDeleted);
      while (unpatch.length) attempt(unpatch.pop());
      edits.clear();
    },
    settings: Settings
  };
})()
