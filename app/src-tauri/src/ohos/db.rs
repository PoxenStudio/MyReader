use std::{collections::HashMap, sync::Arc};

use rusqlite::{types::ValueRef, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{Number, Value as JsonValue};
use tauri::{command, State};
use tokio::sync::Mutex as AsyncMutex;

#[derive(Default)]
pub struct DbInstances(AsyncMutex<HashMap<String, Arc<AsyncMutex<Connection>>>>);

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenOptions {
    #[serde(default)]
    pub readonly: bool,
    #[serde(default)]
    pub file_must_exist: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub rows_affected: u64,
    pub last_insert_id: i64,
}

fn json_to_sql(value: &JsonValue) -> rusqlite::types::Value {
    use rusqlite::types::Value as SqlValue;
    match value {
        JsonValue::Null => SqlValue::Null,
        JsonValue::Bool(b) => SqlValue::Integer(*b as i64),
        JsonValue::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else {
                SqlValue::Real(n.as_f64().unwrap_or_default())
            }
        }
        JsonValue::String(s) => SqlValue::Text(s.clone()),
        // Blobs travel as an array of byte numbers, matching tauri-plugin-turso's
        // decode.rs convention so callers see the same shape on both engines.
        JsonValue::Array(arr) => {
            let bytes: Vec<u8> = arr
                .iter()
                .filter_map(|v| v.as_u64())
                .map(|v| v as u8)
                .collect();
            SqlValue::Blob(bytes)
        }
        JsonValue::Object(_) => SqlValue::Null,
    }
}

fn sql_to_json(value: ValueRef) -> rusqlite::Result<JsonValue> {
    Ok(match value {
        ValueRef::Null => JsonValue::Null,
        ValueRef::Integer(i) => JsonValue::Number(Number::from(i)),
        ValueRef::Real(f) => Number::from_f64(f)
            .map(JsonValue::Number)
            .unwrap_or(JsonValue::Null),
        ValueRef::Text(t) => JsonValue::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => JsonValue::Array(
            b.iter()
                .map(|byte| JsonValue::Number(Number::from(*byte)))
                .collect(),
        ),
    })
}

async fn get_conn(
    instances: &State<'_, DbInstances>,
    path: &str,
) -> Result<Arc<AsyncMutex<Connection>>, String> {
    instances
        .0
        .lock()
        .await
        .get(path)
        .cloned()
        .ok_or_else(|| format!("database not open: {path}"))
}

#[command]
pub(crate) async fn ohos_db_open(
    instances: State<'_, DbInstances>,
    path: String,
    opts: Option<OpenOptions>,
) -> Result<String, String> {
    let mut instances_guard = instances.0.lock().await;
    if instances_guard.contains_key(&path) {
        return Ok(path);
    }

    let opts = opts.unwrap_or_default();
    let mut flags = OpenFlags::SQLITE_OPEN_NO_MUTEX;
    flags |= if opts.readonly {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    } else {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    };
    if !opts.readonly && !opts.file_must_exist {
        flags |= OpenFlags::SQLITE_OPEN_CREATE;
    }

    let path_clone = path.clone();
    let conn = tauri::async_runtime::spawn_blocking(move || {
        Connection::open_with_flags(&path_clone, flags)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    instances_guard.insert(path.clone(), Arc::new(AsyncMutex::new(conn)));
    Ok(path)
}

#[command]
pub(crate) async fn ohos_db_execute(
    instances: State<'_, DbInstances>,
    db: String,
    sql: String,
    params: Vec<JsonValue>,
) -> Result<ExecResult, String> {
    let conn = get_conn(&instances, &db).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = conn.blocking_lock();
        let values: Vec<rusqlite::types::Value> = params.iter().map(json_to_sql).collect();
        let rows_affected = conn
            .execute(&sql, rusqlite::params_from_iter(values))
            .map_err(|e| e.to_string())? as u64;
        Ok(ExecResult {
            rows_affected,
            last_insert_id: conn.last_insert_rowid(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub(crate) async fn ohos_db_select(
    instances: State<'_, DbInstances>,
    db: String,
    sql: String,
    params: Vec<JsonValue>,
) -> Result<Vec<HashMap<String, JsonValue>>, String> {
    let conn = get_conn(&instances, &db).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = conn.blocking_lock();
        let values: Vec<rusqlite::types::Value> = params.iter().map(json_to_sql).collect();
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let column_names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
        let rows = stmt
            .query_map(rusqlite::params_from_iter(values), |row| {
                let mut map = HashMap::with_capacity(column_names.len());
                for (idx, name) in column_names.iter().enumerate() {
                    map.insert(name.clone(), sql_to_json(row.get_ref(idx)?)?);
                }
                Ok(map)
            })
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub(crate) async fn ohos_db_batch(
    instances: State<'_, DbInstances>,
    db: String,
    statements: Vec<String>,
) -> Result<(), String> {
    let conn = get_conn(&instances, &db).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = conn.blocking_lock();
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for sql in &statements {
            tx.execute_batch(sql).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[command]
pub(crate) async fn ohos_db_close(
    instances: State<'_, DbInstances>,
    db: String,
) -> Result<(), String> {
    instances.0.lock().await.remove(&db);
    Ok(())
}
