from pydantic import BaseModel


class AgentToolAvailability(BaseModel):
    name: str
    available: bool
    request_flag: str | None
    reason: str | None
