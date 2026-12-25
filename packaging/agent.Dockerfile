FROM ros:humble-ros-base
COPY traxis-agent /opt/traxis-agent
ENV PATH="/opt/traxis-agent:${PATH}"
CMD ["traxis-agent", "record", "--source", "ros2", "--all", "--output", "/data"]
