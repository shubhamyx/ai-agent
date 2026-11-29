from fastapi import APIRouter, Depends

from app.agents.tools import tool_availability
from app.api.deps import get_current_user
from app.db.models import User
from app.schemas.agents import AgentToolAvailability

router = APIRouter(prefix="/agents", tags=["agents"])


@router.get("/tools", response_model=list[AgentToolAvailability])
async def list_agent_tools(user: User = Depends(get_current_user)):
    return tool_availability()
