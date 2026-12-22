//! `attome init`: install a Solo deployment on an existing PostgreSQL.
//!
//! Solo is the binary and PostgreSQL, nothing else (`docs/architecture.md`):
//! the shared state Redis would hold lives in process memory
//! (`docs/solo-memory-backend.md`). This command writes the configuration for
//! that shape, with freshly generated secrets, and applies the schema:
//!
//! ```text
//! attome init --database-url postgres://postgres:secret@localhost:5432/attome
//! attome serve --bootstrap-admin you@example.com   # prints a one-time password
//! attome serve
//! ```
//!
//! Or in one command, as a Windows service or a systemd unit (U1-T1):
//!
//! ```text
//! attome init --database-url <url> --admin you@example.com --service
//! ```
//!
//! which writes the configuration to the platform data directory, applies the
//! schema, creates the first administrator (printing a one-time password),
//! installs and starts the service and waits until it answers.
//!
//! The database must exist and the connecting role must be able to create
//! roles and tables in it (the migrations create the three application roles).
//! Before writing anything it checks the machine against the Solo minimums
//! ([`super::sizing`]): below them it warns, and it refuses only when the
//! disk is nearly full.
//!
//! The command never touches an existing configuration file unless `--force`
//! is given, and it never prints a secret other than where it writes it.

use std::path::PathBuf;
use std::str::FromStr;

use attome_config::AppConfig;
use rand::RngCore;
use serde_json::{Value, json};
use sqlx::postgres::PgConnectOptions;

const USAGE: &str = "\
attome init: install a Solo deployment (the binary and PostgreSQL, no Redis)

Usage:
  attome init --database-url <url> [--out <file>] [--port <n>] [--force]
              [--no-migrate] [--from-bundle <dir>] [--admin <email>] [--service]
              [--pack <name>]... [--app <sales|service|both|all>]
              [--ai <profile> [--ai-dir <dir>]]

  --database-url  postgres://user:password@host:port/database, a database that
                  exists, reached as a role that can create roles and tables
  --out           where to write the configuration (default ./config.json)
  --port          the HTTP port (default 7865)
  --force         overwrite an existing configuration file
  --no-migrate    write the configuration only; apply the schema later with
                  `attome migrate`
  --from-bundle   an offline bundle directory to verify first
                  (`attome bundle offline` makes one)
  --admin         create the first administrator and print a one-time password
  --pack          install a pack and the packs it needs (repeatable), e.g.
                  --pack crm; applied at every boot through the changeset ledger
  --app           what the deployment is for (default sales): it starts with the
                  platform basics, that app's modules and the modules its packs
                  need; turn on more later in Module Management; `all` turns
                  every module on
  --ai            turn AI on with a local model pack (deploy/model-servers/
                  ai-packs.json); its weights are checked against the pack's
                  checksums before the configuration names them
  --ai-dir        where the pack's weights are (default: the --from-bundle
                  directory)
  --service       install and start Attome as a Windows service or a systemd
                  unit and wait until it answers; the configuration goes to
                  %ProgramData%\\Attome or /var/lib/attome unless --out names it
";

/// What the command was asked to do.
#[derive(Debug)]
struct Args {
    database_url: String,
    out: PathBuf,
    port: u16,
    force: bool,
    migrate: bool,
    /// An offline bundle to verify before installing (U1-T4).
    from_bundle: Option<PathBuf>,
    /// The first administrator's email.
    admin: Option<String>,
    /// Install and start the service (U1-T1).
    service: bool,
    /// Packs to install, in order.
    packs: Vec<String>,
    /// AK6-T1: what the deployment is for, which picks its first modules.
    app: String,
    /// A local AI model pack profile (N26-T2), and where its weights are.
    ai: Option<String>,
    ai_dir: Option<PathBuf>,
}

fn parse_args(raw: &[String]) -> Result<Args, String> {
    let mut database_url = None;
    let mut out = None;
    let mut port = 7865u16;
    let mut force = false;
    let mut migrate = true;
    let mut from_bundle = None;
    let mut admin = None;
    let mut service = false;
    let mut packs = Vec::new();
    let mut app = "sales".to_owned();
    let mut ai = None;
    let mut ai_dir = None;
    let mut it = raw.iter();
    while let Some(arg) = it.next() {
        let mut value = |name: &str| -> Result<String, String> {
            it.next()
                .cloned()
                .ok_or_else(|| format!("{name} needs a value"))
        };
        match arg.as_str() {
            "--database-url" => database_url = Some(value("--database-url")?),
            "--out" => out = Some(PathBuf::from(value("--out")?)),
            "--port" => {
                port = value("--port")?
                    .parse()
                    .map_err(|_| "--port must be a number from 1 to 65535".to_owned())?;
            }
            "--force" => force = true,
            "--no-migrate" => migrate = false,
            "--from-bundle" => from_bundle = Some(PathBuf::from(value("--from-bundle")?)),
            "--admin" => admin = Some(value("--admin")?),
            "--service" => service = true,
            "--pack" => packs.push(value("--pack")?),
            "--app" => app = value("--app")?,
            "--ai" => ai = Some(value("--ai")?),
            "--ai-dir" => ai_dir = Some(PathBuf::from(value("--ai-dir")?)),
            "--help" | "-h" => return Err(USAGE.to_owned()),
            other => return Err(format!("unknown option `{other}`\n\n{USAGE}")),
        }
    }
    let database_url =
        database_url.ok_or_else(|| format!("--database-url is required\n\n{USAGE}"))?;
    if ai_dir.is_some() && ai.is_none() {
        return Err("--ai-dir needs --ai <profile>".to_owned());
    }
    let ai_dir = ai_dir.or_else(|| ai.as_ref().and(from_bundle.clone()));
    if ai.is_some() && ai_dir.is_none() {
        return Err(
            "--ai needs the weights: pass --ai-dir <dir> or --from-bundle <dir>".to_owned(),
        );
    }
    if attome_modules::starter_set(&app).is_none() {
        return Err(format!("--app is sales, service, both or all, not `{app}`"));
    }
    if (service || admin.is_some()) && !migrate {
        return Err("--service and --admin need the schema; drop --no-migrate".to_owned());
    }
    let out = out.unwrap_or_else(|| {
        if service {
            super::service::default_dir().join("config.json")
        } else {
            PathBuf::from("config.json")
        }
    });
    Ok(Args {
        database_url,
        out,
        port,
        force,
        migrate,
        from_bundle,
        admin,
        service,
        packs,
        app,
        ai,
        ai_dir,
    })
}

/// AK6-T1: the modules a new deployment starts with: `app`'s starter set
/// and every module the packs' changesets require, in `MODULE_MAP` order.
/// Pure.
fn first_modules(app: &str, pack_documents: &[Value]) -> Vec<String> {
    let mut wanted: std::collections::BTreeSet<String> = attome_modules::starter_set(app)
        .unwrap_or_default()
        .into_iter()
        .map(str::to_owned)
        .collect();
    for doc in pack_documents {
        for module in doc["requires"]["modules"].as_array().into_iter().flatten() {
            if let Some(name) = module.as_str() {
                wanted.insert(name.to_owned());
            }
        }
    }
    attome_modules::MODULE_MAP
        .iter()
        .map(|(name, _)| (*name).to_owned())
        .filter(|name| wanted.contains(name))
        .collect()
}

/// `asked` with every pack they need (`depends`, read by `depends_of`), each
/// after the packs it needs. Pure but for `depends_of`.
fn packs_in_order(
    asked: &[String],
    depends_of: &impl Fn(&str) -> Result<Vec<String>, String>,
) -> Result<Vec<String>, String> {
    fn add(
        name: &str,
        path: &mut Vec<String>,
        done: &mut Vec<String>,
        depends_of: &impl Fn(&str) -> Result<Vec<String>, String>,
    ) -> Result<(), String> {
        if done.iter().any(|p| p == name) {
            return Ok(());
        }
        if path.iter().any(|p| p == name) {
            return Err(format!("packs need each other: {}", path.join(", ")));
        }
        path.push(name.to_owned());
        for needed in depends_of(name)? {
            add(&needed, path, done, depends_of)?;
        }
        path.pop();
        done.push(name.to_owned());
        Ok(())
    }
    let mut done = Vec::new();
    for name in asked {
        add(name, &mut Vec::new(), &mut done, depends_of)?;
    }
    Ok(done)
}

/// 32 random bytes as hex, for secrets and role passwords.
fn secret() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// The Solo configuration, as JSON. Pure, so a test can build it.
fn solo_config(db: &PgConnectOptions, port: u16) -> Value {
    // Only keys the configuration knows: preflight (and the release gate's
    // install smoke test) refuses an unknown one.
    json!({
        "app": {
            "port": port,
            "server_host": "127.0.0.1",
            "frontend_host": "localhost",
            "frontend_port": port,
            "max_body_size_bytes": 10_485_760,
            "request_timeout_secs": 30,
            "deployment_profile": "development"
        },
        "database": {
            "host": db.get_host(),
            "port": db.get_port(),
            "dbname": db.get_database().unwrap_or("attome"),
            "user": db.get_username(),
            "password": "__DB_PASSWORD__",
            "schema": "public",
            "connection_number": 10,
            "timeout": 5.0,
            "migrate_on_boot": true,
            "runtime": { "user": "attome_runtime", "password": secret() },
            "migrator": { "user": "attome_migrator", "password": secret() },
            "readonly": { "user": "attome_readonly", "password": secret() }
        },
        // Solo keeps its shared state in process memory: no Redis.
        "cache": {
            "backend": "memory",
            "metadata_registry_enabled": true
        },
        // Files on this machine's disk: Solo runs no object store. Before
        // AK1-T1 this pointed at an S3 endpoint nothing served, so uploads,
        // the erasure ledger and the storage health probe all failed.
        "storage": {
            "backend": "local",
            "local": { "path": "__FILES_DIR__", "url_signing_key": secret() }
        },
        "auth": {
            "jwt_secret": secret(),
            "jwt_issuer": "attome",
            "apikey_hash_pepper": secret(),
            "apikey_hash_pepper_id": 0,
            // AK1-T1: an administrator must enrol a second factor at first
            // sign-in, and its secret is encrypted with this key; without it
            // the enrolment answers 500.
            "mfa_encryption_key": secret(),
            // People join by an administrator's invitation link. The
            // built-in default, "disabled", refused every sign-up, so an
            // invitation could never be used and nobody but the first
            // administrator could get in (found installing v0.1.0).
            "registration_mode": "invite",
            // Solo is reached over plain http on this machine until a TLS
            // front is configured; a Secure cookie would never be sent back.
            "secure_cookies": false,
            "oauth_google_client_id": "",
            "oauth_google_client_secret": ""
        },
        "rate_limit": { "anonymous_rpm": 120, "authenticated_rpm": 1200 },
        "observability": {
            "metrics_port": 0,
            "trace_sampling_rate": 0.0,
            "enable_distributed_tracing": false
        },
        "email": {
            "smtp_host": "localhost", "smtp_port": 1025, "smtp_user": "",
            "smtp_password": "", "smtp_from_address": "attome@localhost",
            "smtp_from_name": "Attome", "smtp_use_tls": false
        },
        "google_ai": { "api_key": "" },
        "s2s": { "enabled": false },
        "security": {},
        // Both names of this machine: a browser at 127.0.0.1 was refused
        // every change as cross-site (found installing v0.1.0).
        "cors": { "allowed_origins": [
            format!("http://localhost:{port}"),
            format!("http://127.0.0.1:{port}"),
        ] },
        "jobs": { "run_worker_inline": true }
    })
}

/// Renders the configuration with the bootstrap password filled in. The
/// password comes from the URL the operator passed; it is written to the file
/// the operator chose and nowhere else.
fn render(
    db: &PgConnectOptions,
    port: u16,
    password: &str,
    files_dir: &str,
) -> Result<String, String> {
    let mut config = solo_config(db, port);
    config["database"]["password"] = Value::String(password.to_owned());
    config["storage"]["local"]["path"] = Value::String(files_dir.to_owned());
    serde_json::to_string_pretty(&config).map_err(|e| e.to_string())
}

fn password_of(url: &str) -> Option<String> {
    // `PgConnectOptions` does not expose the password, so read it from the
    // URL (percent-decoded, as the driver would).
    let parsed = url::Url::parse(url).ok()?;
    let raw = parsed.password()?;
    Some(percent_decode(raw))
}

/// Decodes `%XX` escapes; anything malformed is kept as written.
fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(byte) = u8::from_str_radix(&raw[i + 1..i + 3], 16)
        {
            out.push(byte);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Writes one line to standard output; a closed pipe is not worth failing over.
fn say(text: &str) {
    use std::io::Write;
    let _ = writeln!(std::io::stdout().lock(), "{text}");
}

#[tokio::main]
pub async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let raw: Vec<String> = std::env::args().skip(2).collect();
    let mut args = match parse_args(&raw) {
        Ok(args) => args,
        Err(message) => {
            say(&message);
            return Err("attome init: invalid arguments".into());
        }
    };

    // U1-T4: an air-gapped install checks the bundle it came in first.
    if let Some(bundle) = &args.from_bundle {
        super::bundle_offline::verify_or_refuse(bundle)?;
    }

    let db = PgConnectOptions::from_str(&args.database_url)
        .map_err(|e| format!("--database-url is not a PostgreSQL URL: {e}"))?;
    let password = password_of(&args.database_url)
        .ok_or("--database-url must carry the role's password: postgres://user:password@host/db")?;

    if args.out.exists() && !args.force {
        return Err(format!(
            "{} already exists; pass --force to replace it (its secrets would be lost)",
            args.out.display()
        )
        .into());
    }
    // Sizing (U1-T3): warn below the Solo minimums, refuse on a nearly full disk.
    if let Some(parent) = args.out.parent().filter(|dir| !dir.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("cannot create {}: {e}", parent.display()))?;
    }
    let install_dir = args
        .out
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or(std::path::Path::new("."));
    let findings = super::sizing::judge(
        &super::sizing::read(install_dir, args.port),
        &super::sizing::SOLO,
        args.port,
    );
    let mut refused = Vec::new();
    for finding in findings {
        match finding {
            super::sizing::Finding::Warn(text) => say(&format!("warning: {text}")),
            super::sizing::Finding::Refuse(text) => refused.push(text),
        }
    }
    if !refused.is_empty() {
        return Err(format!("attome init: {}", refused.join("; ")).into());
    }

    // The file store sits beside the configuration.
    let files_dir = std::path::absolute(install_dir.join("files"))
        .map_err(|e| format!("cannot resolve the files folder: {e}"))?;
    let mut text = render(&db, args.port, &password, &files_dir.to_string_lossy())?;
    // N26-T2: a local AI pack, its weights checked before they are named.
    if let (Some(profile), Some(dir)) = (&args.ai, &args.ai_dir) {
        let profile = super::ai_pack::prepare(profile, dir)?;
        let mut value: Value = serde_json::from_str(&text)?;
        value["inference"] = super::ai_pack::inference_config(&profile);
        text = serde_json::to_string_pretty(&value)?;
        say(&format!(
            "AI pack {} verified; start its model servers with:
  docker compose -f deploy/model-servers/docker-compose.yml {} up -d",
            profile.name,
            profile
                .compose_profiles
                .iter()
                .map(|p| format!("--profile {p}"))
                .collect::<Vec<_>>()
                .join(" ")
        ));
    }
    if !args.packs.is_empty() {
        let mut value: Value = serde_json::from_str(&text)?;
        let parsed: AppConfig = serde_json::from_str(&text)?;
        let packs = packs_in_order(&args.packs, &|name| {
            attome_api::changeset::boot::read_pack_depends(&parsed, name)
        })?;
        let added: Vec<&str> = packs
            .iter()
            .filter(|p| !args.packs.contains(p))
            .map(String::as_str)
            .collect();
        if !added.is_empty() {
            say(&format!(
                "the packs you chose also need: {}",
                added.join(", ")
            ));
        }
        args.packs = packs;
        value["app"]["packs"] = json!(args.packs);
        text = serde_json::to_string_pretty(&value)?;
        say(&format!(
            "packs to install at the first start: {} (this takes several minutes; the log names each pack as it goes)",
            args.packs.join(", ")
        ));
    }
    // Parse and validate what we are about to write, so a bad value is found
    // here and not at the first boot.
    let config: AppConfig = serde_json::from_str(&text)?;
    config.validate()?;
    std::fs::write(&args.out, &text)?;
    say(&format!("wrote {}", args.out.display()));

    if args.migrate {
        say("applying the schema (this creates the application roles and tables)...");
        let migration_db = crate::boot::apply_schema_migrations(&config).await?;
        crate::role_seed_lock::seed_roles_and_pepper_registry(&migration_db, &config).await?;
        // AK6-T1: a new deployment runs the smallest set of modules; an
        // existing choice (init run again on the same database) stands.
        let mut documents = Vec::new();
        for pack in &args.packs {
            match attome_api::changeset::boot::read_pack_documents(&config, pack) {
                Ok(docs) => documents.extend(docs),
                Err(error) => say(&format!(
                    "warning: pack {pack} could not be read here ({error}); turn on the modules it needs in Module Management"
                )),
            }
        }
        let modules = first_modules(&args.app, &documents);
        let chosen = sqlx::query(
            "INSERT INTO module_configuration (singleton, enabled, enabled_modules, updated_at)              VALUES (TRUE, TRUE, $1, NOW()) ON CONFLICT (singleton) DO NOTHING",
        )
        .bind(&modules)
        .execute(&migration_db)
        .await?
        .rows_affected();
        migration_db.close().await;
        say("schema applied");
        if chosen > 0 {
            say(&format!("modules on: {}", modules.join(", ")));
        }
    }

    if let Some(email) = &args.admin {
        crate::serve::run_bootstrap_admin(&config, email).await?;
    }

    if args.service {
        super::service::run(&[
            "install".to_owned(),
            "--dir".to_owned(),
            install_dir.display().to_string(),
        ])?;
        wait_until_ready(args.port).await?;
        say(&format!(
            "\nAttome is running. Open http://localhost:{}/ and sign in{}.",
            args.port,
            if args.admin.is_some() {
                " with the one-time password above"
            } else {
                ""
            }
        ));
        return Ok(());
    }

    let path = args.out.display().to_string();
    let serve = serve_command(&path, cfg!(windows));
    let admin_step = if args.admin.is_some() {
        String::new()
    } else {
        format!("{serve} --bootstrap-admin you@example.com\n  ")
    };
    say(&format!(
        "\nNext:\n  {admin_step}{serve}\n\nThen open http://localhost:{}/",
        args.port
    ));
    Ok(())
}

/// The command that starts the server on `path`, in the shell of the
/// platform: `CONFIG_FILE=... attome serve` is not PowerShell, and the
/// v0.1.0 install rehearsal on Windows hit that. `config.json` in the
/// current folder is the default, so then no variable is needed. Pure.
fn serve_command(path: &str, windows: bool) -> String {
    if path == "config.json" {
        "attome serve".to_owned()
    } else if windows {
        format!("$env:CONFIG_FILE = \"{path}\"; attome serve")
    } else {
        format!("CONFIG_FILE={path} attome serve")
    }
}

/// Polls `/health/ready` on this machine until the service answers, for at
/// most three minutes.
async fn wait_until_ready(port: u16) -> Result<(), String> {
    say("waiting for the service to answer...");
    let addr = format!("127.0.0.1:{port}");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(180);
    loop {
        let probe_addr = addr.clone();
        let ready = tokio::task::spawn_blocking(move || {
            super::healthcheck::probe(&probe_addr, "/health/ready").unwrap_or(false)
        })
        .await
        .unwrap_or(false);
        if ready {
            return Ok(());
        }
        if std::time::Instant::now() > deadline {
            return Err(format!(
                "the service did not answer on {addr} within 3 minutes; check its log \
                 (Windows: Event Viewer, Linux: journalctl -u attome)"
            ));
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pack_brings_the_packs_it_needs_before_itself() {
        let depends = |name: &str| -> Result<Vec<String>, String> {
            let needs: &[&str] = match name {
                "field-service" => &["sales", "billing"],
                "billing" => &["finance", "sales"],
                "sales" | "finance" => &["crm"],
                "a" => &["b"],
                "b" => &["a"],
                "crm" => &[],
                other => return Err(format!("no pack {other}")),
            };
            Ok(needs.iter().map(|n| (*n).to_owned()).collect())
        };
        let ask = |names: &[&str]| {
            let names: Vec<String> = names.iter().map(|n| (*n).to_owned()).collect();
            packs_in_order(&names, &depends)
        };
        assert_eq!(
            ask(&["field-service", "crm"]).expect("ordered"),
            ["crm", "sales", "finance", "billing", "field-service"]
        );
        assert!(ask(&["a"]).is_err(), "packs that need each other");
        assert!(ask(&["unknown"]).is_err());
    }

    #[test]
    fn the_next_step_is_a_command_the_platform_shell_runs() {
        assert_eq!(serve_command("config.json", true), "attome serve");
        assert_eq!(
            serve_command(r"C:\attome\config.json", true),
            r#"$env:CONFIG_FILE = "C:\attome\config.json"; attome serve"#
        );
        assert_eq!(
            serve_command("/etc/attome/config.json", false),
            "CONFIG_FILE=/etc/attome/config.json attome serve"
        );
    }

    fn db() -> PgConnectOptions {
        PgConnectOptions::from_str("postgres://postgres:pw@localhost:5432/attome").unwrap()
    }

    #[test]
    fn the_solo_configuration_is_valid_and_uses_no_redis() {
        let text = render(&db(), 7865, "pw", "/var/lib/attome/files").unwrap();
        let config: AppConfig = serde_json::from_str(&text).expect("deserialises");
        config.validate().expect("validates");
        // AK1-T1: files go to this machine's disk, not to an object store
        // Solo does not run.
        let value: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(value["storage"]["backend"], "local");
        assert_eq!(value["storage"]["local"]["path"], "/var/lib/attome/files");
        assert_eq!(
            value["storage"]["local"]["url_signing_key"]
                .as_str()
                .unwrap()
                .len(),
            64
        );
        assert_eq!(config.cache.backend, attome_config::CacheBackend::Memory);
        assert!(config.jobs.run_worker_inline);
        // Preflight refuses an unknown key, and the release gate runs it on
        // exactly this file.
        assert_eq!(
            AppConfig::unknown_keys_in(&text).unwrap(),
            Vec::<String>::new()
        );
    }

    #[test]
    fn fresh_deployment_starts_with_the_smallest_module_set() {
        let none: Vec<Value> = Vec::new();
        let sales = first_modules("sales", &none);
        assert!(sales.contains(&"core".to_owned()) && sales.contains(&"sales".to_owned()));
        assert!(
            !sales.contains(&"marketing".to_owned()),
            "marketing waits until it is wanted"
        );
        let packs = vec![json!({"requires": {"modules": ["core", "marketing"]}})];
        let with_pack = first_modules("sales", &packs);
        assert!(
            with_pack.contains(&"marketing".to_owned()),
            "a pack brings the modules it needs"
        );
        assert_eq!(
            first_modules("all", &none).len(),
            attome_modules::MODULE_MAP.len()
        );
    }

    #[test]
    fn each_init_generates_distinct_secrets() {
        let a = solo_config(&db(), 7865);
        let b = solo_config(&db(), 7865);
        assert_ne!(a["auth"]["jwt_secret"], b["auth"]["jwt_secret"]);
        assert_ne!(
            a["database"]["runtime"]["password"],
            b["database"]["runtime"]["password"]
        );
        assert_eq!(a["auth"]["jwt_secret"].as_str().unwrap().len(), 64);
        // The first administrator enrols a second factor (AK1-T1).
        assert_eq!(a["auth"]["mfa_encryption_key"].as_str().unwrap().len(), 64);
        assert_ne!(
            a["auth"]["mfa_encryption_key"],
            b["auth"]["mfa_encryption_key"]
        );
        assert_ne!(a["auth"]["mfa_encryption_key"], a["auth"]["jwt_secret"]);
    }

    #[test]
    fn the_password_is_read_from_the_url() {
        assert_eq!(
            password_of("postgres://u:p%40ss@h:5432/d").as_deref(),
            Some("p@ss")
        );
        assert_eq!(password_of("postgres://u@h/d"), None);
    }

    #[test]
    fn arguments_require_a_database_url_and_reject_unknown_options() {
        assert!(parse_args(&[]).is_err());
        assert!(
            parse_args(&[
                "--database-url".into(),
                "postgres://u:p@h/d".into(),
                "--bogus".into()
            ])
            .is_err()
        );
        let ok = parse_args(&[
            "--database-url".into(),
            "postgres://u:p@h/d".into(),
            "--port".into(),
            "8080".into(),
            "--no-migrate".into(),
        ])
        .unwrap();
        assert_eq!(ok.port, 8080);
        assert!(!ok.migrate);
        assert_eq!(ok.out, PathBuf::from("config.json"));
    }

    #[test]
    fn service_installs_into_the_data_directory_and_needs_the_schema() {
        let url = || vec!["--database-url".to_owned(), "postgres://u:p@h/d".to_owned()];
        let mut args = url();
        args.extend([
            "--service".to_owned(),
            "--admin".to_owned(),
            "a@b.c".to_owned(),
        ]);
        let parsed = parse_args(&args).unwrap();
        assert!(parsed.service);
        assert_eq!(parsed.admin.as_deref(), Some("a@b.c"));
        assert_eq!(
            parsed.out,
            super::super::service::default_dir().join("config.json")
        );
        let mut args = url();
        args.extend(["--service".to_owned(), "--no-migrate".to_owned()]);
        assert!(parse_args(&args).is_err(), "a service needs the schema");
        let mut args = url();
        args.extend([
            "--pack".to_owned(),
            "crm".to_owned(),
            "--pack".to_owned(),
            "sales".to_owned(),
        ]);
        assert_eq!(parse_args(&args).unwrap().packs, ["crm", "sales"]);
        assert_eq!(parse_args(&url()).unwrap().app, "sales");
        let mut args = url();
        args.extend(["--app".to_owned(), "everything".to_owned()]);
        assert!(parse_args(&args).is_err(), "an unknown app is refused");
        let ai = |extra: &[&str]| {
            let mut args = vec!["--database-url".to_owned(), "postgres://u:p@h/d".to_owned()];
            args.extend(extra.iter().map(|s| (*s).to_owned()));
            parse_args(&args)
        };
        assert!(ai(&["--ai", "cpu"]).is_err(), "--ai needs the weights");
        assert!(ai(&["--ai-dir", "w"]).is_err(), "--ai-dir needs --ai");
        let parsed = ai(&["--ai", "cpu", "--from-bundle", "b"]).unwrap();
        assert_eq!(parsed.ai_dir, Some(PathBuf::from("b")));
        let parsed = ai(&["--ai", "cpu", "--ai-dir", "w", "--from-bundle", "b"]).unwrap();
        assert_eq!(parsed.ai_dir, Some(PathBuf::from("w")));
    }
}
