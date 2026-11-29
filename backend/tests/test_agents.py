import sys
from types import ModuleType
import uuid

import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import tool

from app.agents.orchestrator import AgentModelError, AgentStepLimitExceeded, run_agent
from app.agents.tools import (
    CalcError,
    CitationRegistry,
    build_tools,
    calculator,
    safe_eval,
    tool_availability,
)
from app.core.config import settings


class ScriptedModel:
    def __init__(self, responses):
        self.responses = list(responses)
        self.inputs = []
        self.bound_tools = []

    def bind_tools(self, tools):
        self.bound_tools = tools
        return self

    async def ainvoke(self, messages):
        self.inputs.append(list(messages))
        return self.responses.pop(0)


def calculator_call(call_id="call-1"):
    return {
        "name": "calculator",
        "args": {"expression": "19 * 23"},
        "id": call_id,
        "type": "tool_call",
    }


@pytest.mark.asyncio
async def test_agent_executes_tool_then_returns_final_answer():
    model = ScriptedModel(
        [
            AIMessage(content="", tool_calls=[calculator_call()]),
            AIMessage(content="19 times 23 is 437."),
        ]
    )

    answer = await run_agent(
        model,
        [SystemMessage(content="Be helpful"), HumanMessage(content="What is 19 times 23?")],
        [calculator],
        max_steps=2,
        timeout_seconds=5,
    )

    assert answer == "19 times 23 is 437."
    assert [tool.name for tool in model.bound_tools] == ["calculator"]
    tool_messages = [message for message in model.inputs[1] if isinstance(message, ToolMessage)]
    assert len(tool_messages) == 1
    assert tool_messages[0].content == "437"
    assert "available tools" in model.inputs[0][0].content


@pytest.mark.asyncio
async def test_agent_stops_before_exceeding_tool_call_limit():
    model = ScriptedModel(
        [
            AIMessage(content="", tool_calls=[calculator_call("call-1")]),
            AIMessage(content="", tool_calls=[calculator_call("call-2")]),
        ]
    )

    with pytest.raises(AgentStepLimitExceeded):
        await run_agent(
            model,
            [HumanMessage(content="Keep calculating")],
            [calculator],
            max_steps=1,
            timeout_seconds=5,
        )

    assert len(model.inputs) == 2


def test_calculator_accepts_arithmetic_and_rejects_unsafe_or_large_inputs():
    assert safe_eval("sqrt(81) + 2 ** 3") == 17

    with pytest.raises(CalcError):
        safe_eval("__import__('os').system('echo unsafe')")
    with pytest.raises(CalcError):
        safe_eval("9 ** 9 ** 9")
    with pytest.raises(CalcError):
        safe_eval("1" * 201)


def test_web_tool_availability_tracks_tavily_configuration(monkeypatch):
    monkeypatch.setattr(settings, "tavily_api_key", None)
    unavailable = {item["name"]: item for item in tool_availability()}
    assert unavailable["web_search"]["available"] is False

    monkeypatch.setattr(settings, "tavily_api_key", "test-key")
    available = {item["name"]: item for item in tool_availability()}
    assert available["web_search"]["available"] is True


@pytest.mark.asyncio
async def test_build_tools_only_adds_web_search_when_configured(
    monkeypatch, fake_embedder, fake_qdrant
):
    monkeypatch.setattr(settings, "tavily_api_key", None)
    base_tools = build_tools(
        user_id=uuid.uuid4(),
        embedder=fake_embedder,
        qdrant=fake_qdrant,
        citations=CitationRegistry(),
        include_document_search=False,
    )
    assert [item.name for item in base_tools] == ["calculator"]

    class FakeTavilyClient:
        def __init__(self, *, api_key):
            self.api_key = api_key

    fake_tavily = ModuleType("tavily")
    fake_tavily.AsyncTavilyClient = FakeTavilyClient
    monkeypatch.setitem(sys.modules, "tavily", fake_tavily)
    monkeypatch.setattr(settings, "tavily_api_key", "test-key")
    web_tools = build_tools(
        user_id=uuid.uuid4(),
        embedder=fake_embedder,
        qdrant=fake_qdrant,
        citations=CitationRegistry(),
        include_document_search=False,
    )
    assert [item.name for item in web_tools] == ["calculator", "web_search"]


@pytest.mark.asyncio
async def test_document_search_tool_is_bound_to_user_and_selected_documents(
    monkeypatch, fake_embedder, fake_qdrant
):
    user_id = uuid.uuid4()
    document_ids = [uuid.uuid4()]
    captured = []

    async def fake_retrieve(embedder, qdrant, **kwargs):
        captured.append(kwargs)
        return []

    monkeypatch.setattr("app.agents.tools.retrieve", fake_retrieve)
    tools = build_tools(
        user_id=user_id,
        embedder=fake_embedder,
        qdrant=fake_qdrant,
        citations=CitationRegistry(),
        include_document_search=True,
        document_ids=document_ids,
    )
    search_tool = next(item for item in tools if item.name == "search_documents")

    await search_tool.ainvoke({"query": "find my notes"})

    assert captured == [
        {"user_id": user_id, "query": "find my notes", "document_ids": document_ids}
    ]


@pytest.mark.asyncio
async def test_agent_returns_tool_errors_to_model_and_surfaces_model_errors():
    @tool
    def failing_tool(expression: str) -> str:
        """A tool that fails for testing."""
        raise RuntimeError("internal detail")

    model = ScriptedModel(
        [
            AIMessage(
                content="",
                tool_calls=[
                    {
                        "name": "failing_tool",
                        "args": {"expression": "test"},
                        "id": "call-failure",
                        "type": "tool_call",
                    }
                ],
            ),
            AIMessage(content="I could not complete that tool operation."),
        ]
    )

    answer = await run_agent(
        model,
        [HumanMessage(content="Use the tool")],
        [failing_tool],
        max_steps=2,
        timeout_seconds=5,
    )
    failure_messages = [
        message for message in model.inputs[1] if isinstance(message, ToolMessage)
    ]
    assert answer == "I could not complete that tool operation."
    assert failure_messages[0].content == "Tool execution failed. Try another approach."

    class FailedModel(ScriptedModel):
        async def ainvoke(self, messages):
            raise RuntimeError("provider detail")

    with pytest.raises(AgentModelError):
        await run_agent(
            FailedModel([]),
            [HumanMessage(content="Try again")],
            [calculator],
            max_steps=1,
            timeout_seconds=5,
        )
