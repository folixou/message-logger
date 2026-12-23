(function () {
  const { metro, patcher, plugin, storage: st, ui } = vendetta;
  const { React, ReactNative: RN } = metro.common;
  const { Forms } = ui.components;
  const cfg = plugin.storage;
  const h = React.createElement;
  const unpatch = [];

  const DEFAULTS = { logDeleted: true, logEdits: true, logSelf: true };
  const toast = (m) => { try { ui.toasts.showToast(m); } catch (e) {} };
  const warn = (m, e) => { try { vendetta.logger.error(m, e); } catch (_) {} };
  const attempt = (f) => { try { return f(); } catch (e) { warn("Erreur", e); } };

  // ---------- Message logger (en mémoire uniquement) ----------
  const deleted = new Map(); // id -> channelId
  const edits = new Map(); // id -> toutes les versions du texte
  const stats = { events: 0, seen: 0, kept: 0, edited: 0, last: "rien pour l'instant" };

  const formatEdits = (v) => v.map((t, i) => (i < v.length - 1 ? t + " `(avant modif)`" : t)).join("\n");

  function patchLogger() {
    const D = metro.common.FluxDispatcher;
    const Messages = attempt(() => metro.findByStoreName("MessageStore"));
    const Cache = attempt(() => metro.findByProps("_channelMessages"));
    const Users = attempt(() => metro.findByStoreName("UserStore"));
    if (!D || !(Messages || Cache)) {
      stats.last = "version de Discord non prise en charge";
      return toast("Message Logger : " + stats.last);
    }

    const find = (channelId, id) =>
      attempt(() => Messages && Messages.getMessage(channelId, id)) ||
      attempt(() => { const c = Cache && Cache.get(channelId); return c && c.get(id); });

    // Renvoie la raison pour laquelle un message est ignoré, ou rien s'il faut le garder
    const skipReason = (m) => {
      if (!m || !m.author) return "message pas chargé dans l'appli";
      if ((m.flags || 0) & 64) return "message éphémère";
      if (m.state && m.state !== "SENT") return "message pas envoyé";
      if (!cfg.logSelf) {
        const me = attempt(() => Users.getCurrentUser());
        if (me && m.author.id === me.id) return "ton propre message";
      }
    };

    unpatch.push(patcher.before("dispatch", D, (args) => {
      try {
        const ev = args[0];
        stats.events++;
        if (!ev || ev.msgLoggerSkip) return;

        if (ev.type === "MESSAGE_DELETE" && cfg.logDeleted) {
          stats.seen++;
          const m = find(ev.channelId, ev.id);
          const reason = skipReason(m);
          if (reason) { stats.last = "suppression ignorée : " + reason; return; }

          const already = deleted.has(ev.id);
          deleted.set(ev.id, ev.channelId);
          if (!already) stats.kept++;
          stats.last = "message supprimé gardé";
          const content = already ? m.content : "🗑️ **Supprimé**" + (m.content ? " : " + m.content : "");
          // Discord attend un message complet (auteur compris), pas seulement le texte
          const message = Object.assign({}, m, { id: ev.id, channel_id: ev.channelId, guild_id: ev.guildId, content, msgLogger: true });
          return [{
            type: "MESSAGE_UPDATE", guildId: ev.guildId, channelId: ev.channelId, message,
            optimistic: false, sendMessageOptions: {}, isPushNotification: false
          }];
        }

        if (ev.type === "MESSAGE_UPDATE" && cfg.logEdits) {
          const n = ev.message;
          if (!n || typeof n.content !== "string" || !n.edited_timestamp) return;
          const m = find(n.channel_id, n.id);
          if (skipReason(m)) return;
          const versions = edits.get(n.id) || [m.content || ""];
          if (versions[versions.length - 1] !== n.content) { versions.push(n.content); stats.edited++; stats.last = "modification gardée"; }
          if (versions.length < 2) return;
          edits.set(n.id, versions);
          return [Object.assign({}, ev, { message: Object.assign({}, n, { content: formatEdits(versions) }) })];
        }
      } catch (e) { stats.last = "erreur : " + ((e && e.message) || e); warn("Logger", e); }
    }));

    // Change seulement le texte du message gardé, sans toucher aux images ni aux réactions
    const Records = attempt(() => metro.findByProps("updateMessageRecord", "createMessageRecord"));
    if (Records) attempt(() => unpatch.push(patcher.instead("updateMessageRecord", Records, function (args, orig) {
      const [old, next] = args;
      if (next && next.msgLogger && old && typeof old.set === "function") {
        const r = attempt(() => old.set("content", next.content));
        if (r && r.content === next.content) return r;
      }
      return orig.apply(this, args);
    })));

    // Fond rouge sur les messages supprimés
    const Row = attempt(() => metro.findByName("RowManager"));
    if (Row && Row.prototype && Row.prototype.generate) attempt(() => unpatch.push(patcher.after("generate", Row.prototype, (args, row) => {
      try {
        const m = args[0] && args[0].message;
        if (!row || !m || !deleted.has(m.id)) return;
        row.backgroundHighlight = Object.assign({}, row.backgroundHighlight, {
          backgroundColor: RN.processColor("#da373c22"), gutterColor: RN.processColor("#da373cff")
        });
      } catch (e) {}
    })));

    // Quand tu modifies ton message, l'éditeur ne montre que la dernière version
    const Actions = attempt(() => metro.findByProps("sendMessage", "startEditMessage"));
    if (Actions) attempt(() => unpatch.push(patcher.before("startEditMessage", Actions, (args) => {
      const v = edits.get(args[1]);
      if (v && typeof args[2] === "string") args[2] = v[v.length - 1];
    })));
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
    const [, refresh] = React.useState(0);
    const sw = (key, label, subLabel) => h(Forms.FormSwitchRow, {
      key, label, subLabel, value: !!cfg[key], onValueChange: (v) => { cfg[key] = v; }
    });
    return h(RN.ScrollView, { style: { flex: 1 }, contentContainerStyle: { paddingBottom: 40 } },
      sw("logDeleted", "Garder les messages supprimés", "Marqués 🗑️, jusqu'à la fermeture de l'appli"),
      sw("logEdits", "Garder les messages modifiés", "Affiche l'ancien texte au-dessus du nouveau"),
      sw("logSelf", "Mes messages aussi", "Pratique pour tester sur toi-même"),
      h(Forms.FormRow, {
        key: "diag", label: "Diagnostic (appuie pour actualiser)",
        subLabel: "Événements : " + stats.events + " | Suppressions vues : " + stats.seen + " | Gardées : " + stats.kept +
          " | Modifs : " + stats.edited + "\nDernier : " + stats.last,
        onPress: () => refresh((x) => x + 1)
      }),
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
