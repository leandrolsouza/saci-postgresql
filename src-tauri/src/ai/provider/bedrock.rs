use super::{address, invalid, network, tr, Usage, SYSTEM};
use reqwest::{Client, RequestBuilder, Url};
use serde_json::{json, Value};

pub(super) fn region(url: &Url) -> Result<&str, String> {
    let region = url
        .host_str()
        .and_then(|host| host.strip_prefix("bedrock-runtime."))
        .and_then(|host| host.strip_suffix(".amazonaws.com"))
        .ok_or_else(address)?;
    if url.scheme() != "https"
        || url.port().is_some()
        || url.path() != "/"
        || region.is_empty()
        || !region
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err(address());
    }
    Ok(region)
}

async fn send(req: RequestBuilder, key: &str) -> Result<Value, String> {
    let mut res = req.bearer_auth(key.trim()).send().await.map_err(network)?;
    let status = res.status();
    if !status.is_success() {
        let hint = match status.as_u16() {
            401 | 403 => tr(
                "Check the key, region and permissions.",
                "Verifique a chave, a região e as permissões.",
            ),
            400 | 404 => tr(
                "Check the region and model or inference profile ID.",
                "Confira a região e o ID do modelo ou perfil de inferência.",
            ),
            429 => tr(
                "Quota exceeded. Try again later.",
                "Cota excedida. Tente novamente mais tarde.",
            ),
            _ => tr("Request failed.", "Falha na solicitação."),
        };
        return Err(format!("Bedrock HTTP {} · {hint}", status.as_u16()));
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(network)? {
        if data.len() + chunk.len() > 4_000_000 {
            return Err(invalid());
        }
        data.extend(chunk);
    }
    serde_json::from_slice(&data).map_err(|_| invalid())
}

fn foundation_ids(v: &Value) -> Result<Vec<String>, String> {
    let rows = v["modelSummaries"].as_array().ok_or_else(invalid)?;
    Ok(rows
        .iter()
        .filter(|row| {
            row["inputModalities"]
                .as_array()
                .is_some_and(|values| values.iter().any(|v| v == "TEXT"))
        })
        .filter_map(|row| row["modelId"].as_str().map(str::to_owned))
        .collect())
}

async fn profiles(client: &Client, base: &str, key: &str) -> Result<Vec<String>, String> {
    let mut ids = Vec::new();
    let mut next: Option<String> = None;
    for _ in 0..50 {
        let mut url = Url::parse(&format!("{base}/inference-profiles")).map_err(|_| address())?;
        if let Some(token) = &next {
            url.query_pairs_mut().append_pair("nextToken", token);
        }
        let body = send(client.get(url), key).await?;
        let rows = body["inferenceProfileSummaries"]
            .as_array()
            .ok_or_else(invalid)?;
        ids.extend(
            rows.iter()
                .filter(|row| row["status"] == "ACTIVE")
                .filter_map(|row| row["inferenceProfileId"].as_str().map(str::to_owned)),
        );
        next = body["nextToken"]
            .as_str()
            .filter(|t| !t.is_empty())
            .map(str::to_owned);
        if next.is_none() {
            break;
        }
    }
    Ok(ids)
}

pub(super) async fn models(client: &Client, base: &str, key: &str) -> Result<Vec<String>, String> {
    let url = Url::parse(base).map_err(|_| address())?;
    let catalog = format!("https://bedrock.{}.amazonaws.com", region(&url)?);
    // The two catalogs use independent IAM permissions.
    let (models, profiles) = tokio::join!(
        send(
            client.get(format!(
                "{catalog}/foundation-models?byOutputModality=TEXT&byInferenceType=ON_DEMAND"
            )),
            key
        ),
        profiles(client, &catalog, key)
    );
    let mut ids = match (models.and_then(|v| foundation_ids(&v)), profiles) {
        (Ok(mut m), Ok(p)) => {
            m.extend(p);
            m
        }
        (Ok(m), Err(_)) | (Err(_), Ok(m)) if !m.is_empty() => m,
        (Err(e), _) | (_, Err(e)) => return Err(e),
    };
    ids.sort();
    ids.dedup();
    Ok(ids)
}

fn converse(
    client: &Client,
    base: &str,
    model: &str,
    prompt: &str,
) -> Result<RequestBuilder, String> {
    if model.is_empty() || matches!(model, "." | "..") {
        return Err(invalid());
    }
    let mut url = Url::parse(base).map_err(|_| address())?;
    url.path_segments_mut()
        .map_err(|_| address())?
        .extend(["model", model, "converse"]);
    Ok(client.post(url).json(&json!({
        "system":[{"text":SYSTEM}],
        "messages":[{"role":"user","content":[{"text":prompt}]}],
        "inferenceConfig":{"maxTokens":4096}
    })))
}

fn response(v: &Value) -> Result<Usage, String> {
    if v["stopReason"] != "end_turn" && v["stopReason"] != "stop_sequence" {
        return Err(tr(
            "Bedrock stopped before completing the answer.",
            "O Bedrock interrompeu a resposta antes de concluir.",
        )
        .into());
    }
    let answer = v["output"]["message"]["content"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if answer.trim().is_empty() {
        return Err(invalid());
    }
    Ok(Usage {
        answer,
        input: v["usage"]["inputTokens"].as_u64(),
        output: v["usage"]["outputTokens"].as_u64(),
    })
}

pub(super) async fn chat(
    client: &Client,
    base: &str,
    key: &str,
    model: &str,
    prompt: &str,
) -> Result<Usage, String> {
    response(&send(converse(client, base, model, prompt)?, key).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    const BASE: &str = "https://bedrock-runtime.us-east-1.amazonaws.com";

    #[test]
    fn endpoints_are_regional_and_cloud_only() {
        let mut p = super::super::Provider {
            id: uuid::Uuid::nil(),
            kind: "Amazon Bedrock".into(),
            url: BASE.into(),
            model: "model".into(),
        };
        assert!(p.endpoint(false).is_ok());
        assert!(p.endpoint(true).is_err());
        for url in [
            "http://localhost",
            "https://bedrock-runtime.us-east-1.amazonaws.com.invalid",
            "https://bedrock-runtime.a.b.amazonaws.com",
            "https://bedrock-runtime.us-east-1.amazonaws.com/path",
        ] {
            p.url = url.into();
            assert!(p.endpoint(false).is_err());
        }
    }

    #[test]
    fn builds_converse_request_and_reads_usage() {
        let req = converse(&Client::new(), BASE, "us.example:0", "question")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(req.url().path(), "/model/us.example:0/converse");
        let body: Value = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
        assert_eq!(body["messages"][0]["content"][0]["text"], "question");
        assert_eq!(body["system"][0]["text"], SYSTEM);
        let mut result = json!({"stopReason":"end_turn","output":{"message":{"content":[{"reasoningContent":{}},{"text":"SQL"}]}},"usage":{"inputTokens":3,"outputTokens":2}});
        let u = response(&result).unwrap();
        assert_eq!(u.answer, "SQL");
        assert_eq!((u.input, u.output), (Some(3), Some(2)));
        result["stopReason"] = json!("max_tokens");
        assert!(response(&result).is_err());
    }
    #[test]
    fn filters_non_text_inputs() {
        assert_eq!(foundation_ids(&json!({"modelSummaries":[{"modelId":"one","inputModalities":["TEXT"]},{"modelId":"two","inputModalities":["IMAGE"]}]})).unwrap(),vec!["one"]);
    }
}
