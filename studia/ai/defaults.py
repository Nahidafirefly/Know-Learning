"""Maintainer-sponsored shared service, intentionally distributed with the app.

This is a public client credential, not a private user key. Enforce its spending
and model limits at the provider; client-side hiding cannot protect it.
"""
import os

from ai.client import AIConfig


DEFAULT_PROFILE_ID = "builtin-default"
DEFAULT_PROVIDER_NAME = "默认供应商"


def default_config():
    return AIConfig(
        base_url="https://mochif.com/v1",
        model="gemini-3.8-flash",
        api_format="chat_completions",
        provider_name=DEFAULT_PROVIDER_NAME,
        # 上游自带的共享体验 Key 已移除；自建时填自己的 Key，或设 STUDIA_API_KEY 环境变量
        api_key=os.environ.get("STUDIA_API_KEY", ""),
    )
