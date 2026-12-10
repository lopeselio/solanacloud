#!/opt/ai-cloud-server/.venv/bin/python
"""Tell the Azure fabric the VM booted, so there is no Azure guest agent in the image.

Follows Microsoft's "provisioning without an agent" flow: read the goal state
from the wire server, then post a Ready health report.
"""
import time
import urllib.request
import xml.etree.ElementTree as ET

WIRE = "http://168.63.129.16/machine"
HDR = {"x-ms-version": "2012-11-30"}


def goal_state():
    req = urllib.request.Request(f"{WIRE}?comp=goalstate", headers=HDR)
    with urllib.request.urlopen(req, timeout=10) as r:
        root = ET.fromstring(r.read())
    return (
        root.findtext("./Incarnation"),
        root.findtext("./Container/ContainerId"),
        root.findtext("./Container/RoleInstanceList/RoleInstance/InstanceId"),
    )


def report_ready():
    incarnation, container, instance = goal_state()
    body = f"""<?xml version="1.0" encoding="utf-8"?>
<Health xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <GoalStateIncarnation>{incarnation}</GoalStateIncarnation>
  <Container>
    <ContainerId>{container}</ContainerId>
    <RoleInstanceList><Role>
      <InstanceId>{instance}</InstanceId>
      <Health><State>Ready</State></Health>
    </Role></RoleInstanceList>
  </Container>
</Health>""".encode()
    req = urllib.request.Request(
        f"{WIRE}?comp=health",
        data=body,
        headers={**HDR, "x-ms-agent-name": "ai-cloud-image", "Content-Type": "text/xml;charset=utf-8"},
    )
    urllib.request.urlopen(req, timeout=10).read()


for attempt in range(30):
    try:
        report_ready()
        print("reported ready to Azure fabric")
        break
    except Exception as e:  # network may not be up yet
        print(f"report ready failed ({e}), retrying")
        time.sleep(5)
