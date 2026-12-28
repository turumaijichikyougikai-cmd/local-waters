CXX      := clang++
CXXFLAGS := -std=c++20 -O3 -Wall -Wextra -pthread
TARGET   := aquarium_server

.PHONY: all server clean

all: server

$(TARGET): src/aquarium_server.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

server: $(TARGET)

clean:
	rm -rf $(TARGET) build LocalWaters.app
