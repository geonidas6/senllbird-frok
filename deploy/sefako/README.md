# Configuration Sefako

Ce dossier contient une copie publiable de la configuration du service Sellbird : offre, ciblage mondial avec priorité francophone, messages en français, signature WhatsApp, limite de cinq premiers e-mails par jour et envoi automatique. Les pays placés dans `autopilot_hold_countries` restent à valider avant une prospection non sollicitée.

Pour préparer une nouvelle installation, copier `sellbird.local.example.yaml` vers `sellbird.local.yaml`, puis copier `product_knowledge.md` et `email_rules.md` vers `skills/`. Ces trois fichiers actifs sont ignorés par Git afin que les adaptations locales restent privées.

Les identifiants de messagerie, la clé du coffre chiffré, la base de prospects et les journaux ne font pas partie du dépôt. Configurer les paramètres SMTP et IMAP de l'adresse principale dans `.env` avec des références vers le coffre du serveur (`SMTP_PASSWORD_REF` et `IMAP_PASSWORD_REF`) avant de démarrer. Tester la connexion de la boîte depuis l'interface, puis vérifier le mode d'envoi et le domaine public.

Une boîte secondaire peut continuer un fil déjà entamé avec elle. Avec `new_threads_main_only: true`, les nouvelles conversations sortent par la boîte principale, sauf si une campagne choisit explicitement un autre ensemble de boîtes.
