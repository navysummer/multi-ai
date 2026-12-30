//go:build !android

package main

/*
#include <stdint.h>
*/
import "C"

//export MultiAiSingBoxSetBypassNetwork
func MultiAiSingBoxSetBypassNetwork(netHandle C.uint64_t) {
	_ = netHandle
}

//export MultiAiSingBoxEnsureProtectServer
func MultiAiSingBoxEnsureProtectServer(socketPath *C.char, errorBuffer *C.char, errorCapacity C.size_t) C.int {
	_ = socketPath
	_ = errorBuffer
	_ = errorCapacity
	return 0
}

//export MultiAiSingBoxProbeProtect
func MultiAiSingBoxProbeProtect(_ *C.char) C.int {
	return 0
}
